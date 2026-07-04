#!/usr/bin/env node

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import process from "node:process";

const DEFAULT_BASE_URL = "https://192.168.133.132";
const LOCAL_CML_HOST = "192.168.133.132";
const REQUEST_TIMEOUT_MS = 15000;
const MUTATION_FLAG = "YES_CREATE_ONE_NODE_PROOF";
const STOP_FLAG = "YES_STOP_ONE_NODE_PROOF";
const DEFAULT_LAB_NAME = "ccna-phase-0-iol-l2-proof";
const DEFAULT_NODE_KIND = "IOL-L2";

main().catch((error) => {
  console.error(`CML one-node proof failed: ${sanitizeError(error)}`);
  process.exitCode = error.exitCode || 1;
});

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const config = readConfig();
  printPlan(config, args);

  if (args.plan) return;

  const token = await authenticate(config);

  if (args.collect) {
    const lab = await findProofLab(config, token, config.labName);
    const node = await findProofNode(config, token, lab.id);
    const state = await waitForNodeState(config, token, lab.id, node.id);
    const log = await getConsoleLog(config, token, lab.id, node.id);
    const evidencePath = writeEvidence(config, lab, node, state, node.definition, log);
    console.log(`Found lab: ${config.labName} (${lab.id})`);
    console.log(`Collected node: ${node.id}`);
    console.log(`Latest node state: ${JSON.stringify(state)}`);
    console.log(`Evidence written: ${evidencePath}`);
    return;
  }

  if (args.stop) {
    if (process.env.CCNA_CML_ALLOW_MUTATION !== STOP_FLAG) {
      throw userError(`Refusing to stop a CML node. Set CCNA_CML_ALLOW_MUTATION=${STOP_FLAG} and rerun with --stop.`);
    }
    const lab = await findProofLab(config, token, config.labName);
    const node = await findProofNode(config, token, lab.id);
    await stopNode(config, token, lab.id, node.id);
    const state = await waitForStoppedNode(config, token, lab.id, node.id);
    console.log(`Stopped node: ${node.id}`);
    console.log(`Latest node state: ${JSON.stringify(state)}`);
    console.log("The proof lab was not deleted or wiped.");
    return;
  }

  const nodeDefinition = await selectNodeDefinition(config, token, config.nodeKind);
  await assertNoLabNameConflict(config, token, config.labName);
  console.log(`Selected node definition: ${nodeDefinition.id} (${nodeDefinition.label})`);
  console.log(`Lab name is available: ${config.labName}`);

  if (args.preflight) {
    console.log("Preflight complete. No lab was created.");
    return;
  }

  if (process.env.CCNA_CML_ALLOW_MUTATION !== MUTATION_FLAG) {
    throw userError(`Refusing to create/start a CML lab. Set CCNA_CML_ALLOW_MUTATION=${MUTATION_FLAG} and rerun with --execute.`);
  }

  const lab = await createProofLab(config, token);
  const node = await createProofNode(config, token, lab.id, nodeDefinition.id);
  await startNode(config, token, lab.id, node.id);
  const state = await waitForNodeState(config, token, lab.id, node.id);
  const log = await getConsoleLog(config, token, lab.id, node.id);
  const evidencePath = writeEvidence(config, lab, node, state, nodeDefinition, log);

  console.log(`Created lab: ${config.labName} (${lab.id})`);
  console.log(`Started node: ${node.id}`);
  console.log(`Latest node state: ${JSON.stringify(state)}`);
  console.log(`Evidence written: ${evidencePath}`);
  console.log("Stop the proof lab after evidence review. This helper intentionally does not delete or wipe labs.");
}

function parseArgs(argv) {
  const args = { plan: true, preflight: false, execute: false, collect: false, stop: false };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--plan") {
      args.plan = true;
      args.preflight = false;
      args.execute = false;
      args.collect = false;
      args.stop = false;
    } else if (arg === "--preflight") {
      args.plan = false;
      args.preflight = true;
      args.execute = false;
      args.collect = false;
      args.stop = false;
    } else if (arg === "--execute") {
      args.plan = false;
      args.preflight = false;
      args.execute = true;
      args.collect = false;
      args.stop = false;
    } else if (arg === "--collect") {
      args.plan = false;
      args.preflight = false;
      args.execute = false;
      args.collect = true;
      args.stop = false;
    } else if (arg === "--stop") {
      args.plan = false;
      args.preflight = false;
      args.execute = false;
      args.collect = false;
      args.stop = true;
    } else {
      throw userError(`Unknown option: ${arg}`);
    }
  }
  return args;
}

function readConfig() {
  const baseUrl = parseBaseUrl(process.env.CML_BASE_URL || DEFAULT_BASE_URL);
  const labName = process.env.CML_PROOF_LAB_NAME || DEFAULT_LAB_NAME;
  const nodeKind = process.env.CML_PROOF_NODE || DEFAULT_NODE_KIND;
  return {
    baseUrl,
    username: process.env.CML_USERNAME || "",
    password: process.env.CML_PASSWORD || "",
    labName,
    nodeKind,
  };
}

function printPlan(config, args) {
  console.log(`CML base URL: ${formatBaseUrl(config.baseUrl)}`);
  console.log(`Lab: ${config.labName}`);
  console.log(`Node kind: ${config.nodeKind}`);
  console.log(`Mode: ${args.execute ? "execute" : args.preflight ? "preflight" : args.collect ? "collect" : args.stop ? "stop" : "plan"}`);
  console.log("Safety: execute creates at most one proof lab; stop only stops that proof node; no mode deletes or wipes labs");
}

async function authenticate(config) {
  if (config.baseUrl.protocol !== "https:") {
    throw userError("Refusing to send CML credentials over a non-HTTPS CML_BASE_URL.");
  }
  if (!config.username || !config.password) {
    throw userError("Set CML_USERNAME and CML_PASSWORD for --preflight or --execute.");
  }
  const response = await cmlRequest(config, "/api/v0/authenticate", {
    method: "POST",
    body: { username: config.username, password: config.password },
  });
  const token = extractToken(response.data);
  if (!token) throw new Error("Authentication succeeded but no token was returned.");
  return token;
}

async function selectNodeDefinition(config, token, nodeKind) {
  const response = await cmlRequest(config, "/api/v0/node_definitions", { token });
  const definitions = normalizeNodeDefinitions(response.data);
  const wanted = nodeKind.toLowerCase();
  const match = definitions.find((definition) => {
    const values = [definition.id, definition.label, definition.description].filter(Boolean).map((value) => value.toLowerCase());
    if (wanted === "iol-l2" || wanted === "ioll2") {
      return values.some((value) => value.includes("iol-l2") || value.includes("iol l2") || value.includes("ioll2"));
    }
    if (wanted === "iol") {
      return values.some((value) => /\biol\b/.test(value) && !/(l2|layer 2|switch)/.test(value));
    }
    return values.some((value) => value.includes(wanted));
  });
  if (!match) throw userError(`Could not find a CML node definition matching ${nodeKind}.`);
  return match;
}

async function assertNoLabNameConflict(config, token, labName) {
  const response = await cmlRequest(config, "/api/v0/labs?with_data=true", { token });
  const labs = Array.isArray(response.data) ? response.data : [];
  const conflict = labs.find((lab) => lab.lab_title === labName || lab.title === labName);
  if (conflict) {
    throw userError(`A lab named "${labName}" already exists. Rename or remove it manually before running proof automation.`);
  }
}

async function findProofLab(config, token, labName) {
  const response = await cmlRequest(config, "/api/v0/labs?with_data=true", { token });
  const labs = normalizeLabs(response.data);
  const lab = labs.find((candidate) => candidate.title === labName);
  if (!lab) throw userError(`Could not find an existing lab named "${labName}" for evidence collection.`);
  return lab;
}

async function findProofNode(config, token, labId) {
  const response = await cmlRequest(config, `/api/v0/labs/${labId}/nodes`, { token });
  const nodeIds = normalizeNodeIds(response.data);
  if (nodeIds.length === 0) throw userError(`Lab ${labId} has no nodes to collect evidence from.`);

  const details = [];
  for (const nodeId of nodeIds) {
    const detail = await getNodeDetail(config, token, labId, nodeId);
    details.push(detail);
  }

  const preferred = details.find((node) => node.label === "proof-1") || details[0];
  return {
    ...preferred,
    definition: {
      id: preferred.nodeDefinition || "unknown",
      label: preferred.nodeDefinition || "unknown",
    },
  };
}

async function getNodeDetail(config, token, labId, nodeId) {
  const response = await cmlRequest(config, `/api/v0/labs/${labId}/nodes/${nodeId}`, { token });
  const data = response.data && typeof response.data === "object" ? response.data : {};
  return {
    id: firstString(nodeId, data.id),
    label: firstString(data.label, data.name, ""),
    nodeDefinition: firstString(data.node_definition, data.node_definition_id, data.node_type, data.type, ""),
    raw: data,
  };
}

async function createProofLab(config, token) {
  const response = await cmlRequest(config, "/api/v0/labs", {
    method: "POST",
    token,
    body: {
      title: config.labName,
      description: "CCNA study Phase 0.2 one-node boot proof. Created by labctl proof helper.",
      notes: "owner=ccna-study-labctl; purpose=phase-0-iol-boot-proof",
    },
  });
  const labId = response.data?.id;
  if (!labId) throw new Error("CML created a lab but did not return an ID.");
  return { id: labId };
}

async function createProofNode(config, token, labId, nodeDefinitionId) {
  const response = await cmlRequest(config, `/api/v0/labs/${labId}/nodes?populate_interfaces=true`, {
    method: "POST",
    token,
    body: {
      label: "proof-1",
      x: 0,
      y: 0,
      node_definition: nodeDefinitionId,
    },
  });
  const nodeId = response.data?.id;
  if (!nodeId) throw new Error("CML created a node but did not return an ID.");
  return { id: nodeId };
}

async function startNode(config, token, labId, nodeId) {
  await cmlRequest(config, `/api/v0/labs/${labId}/nodes/${nodeId}/state/start`, {
    method: "PUT",
    token,
  });
}

async function stopNode(config, token, labId, nodeId) {
  await cmlRequest(config, `/api/v0/labs/${labId}/nodes/${nodeId}/state/stop`, {
    method: "PUT",
    token,
  });
}

async function waitForNodeState(config, token, labId, nodeId) {
  const deadline = Date.now() + 10 * 60 * 1000;
  let latest = null;
  while (Date.now() < deadline) {
    const response = await cmlRequest(config, `/api/v0/labs/${labId}/nodes/${nodeId}/state`, { token });
    latest = response.data;
    const stateText = JSON.stringify(latest).toLowerCase();
    console.log(`Node state: ${stateText}`);
    if (/(booted|started|active|running|true)/.test(stateText)) return latest;
    await delay(15000);
  }
  return latest;
}

async function waitForStoppedNode(config, token, labId, nodeId) {
  const deadline = Date.now() + 5 * 60 * 1000;
  let latest = null;
  while (Date.now() < deadline) {
    const response = await cmlRequest(config, `/api/v0/labs/${labId}/nodes/${nodeId}/state`, { token });
    latest = response.data;
    const stateText = JSON.stringify(latest).toLowerCase();
    console.log(`Node state: ${stateText}`);
    if (/(defined|stopped|false)/.test(stateText)) return latest;
    await delay(10000);
  }
  return latest;
}

async function getConsoleLog(config, token, labId, nodeId) {
  try {
    const response = await cmlRequest(config, `/api/v0/labs/${labId}/nodes/${nodeId}/consoles/0/log?lines=200`, { token });
    return typeof response.data === "string" ? response.data : JSON.stringify(response.data, null, 2);
  } catch (error) {
    return `Console log unavailable: ${error.message}`;
  }
}

function writeEvidence(config, lab, node, state, nodeDefinition, log) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.resolve("00-dashboard");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `cml-one-node-proof-${timestamp}.txt`);
  const body = [
    "CML one-node proof evidence",
    `Captured: ${new Date().toISOString()}`,
    `CML: ${formatBaseUrl(config.baseUrl)}`,
    `Lab: ${config.labName}`,
    `Lab ID: ${lab.id}`,
    `Node ID: ${node.id}`,
    `Node definition: ${nodeDefinition.id} (${nodeDefinition.label})`,
    `State: ${JSON.stringify(state)}`,
    "",
    "Console log tail:",
    log || "(empty)",
    "",
  ].join("\n");
  fs.writeFileSync(outPath, body, "utf8");
  return outPath;
}

async function cmlRequest(config, pathName, options = {}) {
  const method = options.method || "GET";
  const url = new URL(pathName, config.baseUrl);
  const body = options.body === undefined ? null : JSON.stringify(options.body);
  const headers = {
    Accept: "application/json",
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
  };
  const transport = url.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method,
        headers,
        timeout: REQUEST_TIMEOUT_MS,
        ...(isLocalSelfSignedCml(config.baseUrl) ? { rejectUnauthorized: false } : {}),
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const data = parseJsonMaybe(text);
          const result = { statusCode: response.statusCode || 0, data, text };
          if (result.statusCode >= 200 && result.statusCode < 300) {
            resolve(result);
            return;
          }
          reject(new Error(`${method} ${url.pathname} returned HTTP ${result.statusCode}${errorDetails(data, text)}`));
        });
      }
    );

    request.on("timeout", () => request.destroy(new Error(`${method} ${url.pathname} timed out`)));
    request.on("error", reject);
    if (body) request.write(body);
    request.end();
  });
}

function normalizeNodeDefinitions(data) {
  if (Array.isArray(data)) return data.map((item) => definitionEntry("", item));
  if (!data || typeof data !== "object") return [];
  if (Array.isArray(data.node_definitions)) return data.node_definitions.map((item) => definitionEntry("", item));
  return Object.entries(data).map(([key, value]) => definitionEntry(key, value));
}

function normalizeLabs(data) {
  const source = Array.isArray(data) ? data : data?.labs;
  if (!Array.isArray(source)) return [];
  return source.map((lab) => {
    if (typeof lab === "string") return { id: lab, title: lab };
    const objectValue = lab && typeof lab === "object" && !Array.isArray(lab) ? lab : {};
    return {
      id: firstString(objectValue.id, objectValue.lab_id, objectValue.uuid),
      title: firstString(objectValue.lab_title, objectValue.title, objectValue.name),
      raw: objectValue,
    };
  });
}

function normalizeNodeIds(data) {
  const source = Array.isArray(data) ? data : data?.nodes;
  if (Array.isArray(source)) {
    return source
      .map((node) => (typeof node === "string" ? node : firstString(node?.id, node?.node_id, node?.uuid)))
      .filter(Boolean);
  }
  if (data && typeof data === "object") return Object.keys(data).filter(Boolean);
  return [];
}

function definitionEntry(key, value) {
  const objectValue = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const id = firstString(key, objectValue.id, objectValue.node_definition, objectValue.name, objectValue.label);
  const label = firstString(objectValue.label, objectValue.name, objectValue.description, id);
  const description = firstString(objectValue.description, "");
  return { id, label, description };
}

function parseBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw userError(`CML_BASE_URL is not a valid URL: ${value}`);
  }
  if (!["https:", "http:"].includes(url.protocol)) throw userError(`CML_BASE_URL must use http or https, got ${url.protocol}`);
  url.pathname = url.pathname.replace(/\/+$/, "");
  url.search = "";
  url.hash = "";
  return url;
}

function extractToken(data) {
  if (typeof data === "string") return data;
  if (!data || typeof data !== "object") return "";
  for (const key of ["token", "access_token", "bearer_token", "jwt"]) {
    if (typeof data[key] === "string" && data[key]) return data[key];
  }
  return "";
}

function parseJsonMaybe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function errorDetails(data, text) {
  const detail = data && typeof data === "object" ? data.description || data.message || data.error || JSON.stringify(data) : text;
  const compact = String(detail || "").replace(/\s+/g, " ").trim();
  return compact ? `: ${compact.slice(0, 500)}` : "";
}

function isLocalSelfSignedCml(baseUrl) {
  return baseUrl.protocol === "https:" && baseUrl.hostname === LOCAL_CML_HOST;
}

function formatBaseUrl(baseUrl) {
  const basePath = baseUrl.pathname === "/" ? "" : baseUrl.pathname;
  return `${baseUrl.origin}${basePath}`;
}

function sanitizeError(error) {
  let message = error?.message || String(error);
  for (const secret of [process.env.CML_PASSWORD, process.env.CML_USERNAME]) {
    if (secret) message = message.replaceAll(secret, "[hidden]");
  }
  return message;
}

function userError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printHelp() {
  console.log(`
CML one-node boot proof helper.

Usage:
  node 06-tools/cml/cml-one-node-proof.mjs --plan
  node 06-tools/cml/cml-one-node-proof.mjs --preflight
  node 06-tools/cml/cml-one-node-proof.mjs --execute
  node 06-tools/cml/cml-one-node-proof.mjs --collect
  node 06-tools/cml/cml-one-node-proof.mjs --stop

Environment:
  CML_BASE_URL                 Defaults to ${DEFAULT_BASE_URL}
  CML_USERNAME                 Required for --preflight and --execute
  CML_PASSWORD                 Required for --preflight and --execute
  CML_PROOF_LAB_NAME           Defaults to ${DEFAULT_LAB_NAME}
  CML_PROOF_NODE               Defaults to ${DEFAULT_NODE_KIND}
  CCNA_CML_ALLOW_MUTATION      Must equal ${MUTATION_FLAG} for --execute
                                  or ${STOP_FLAG} for --stop

Behavior:
  --plan       Print the intended proof lab shape; no credentials needed.
  --preflight  Authenticate, verify node definition, and check lab-name conflict.
  --execute    Create one lab, add one node, start it, and write evidence.
  --collect    Refresh evidence from an existing proof lab without creating anything.
  --stop       Stop the proof node only; never delete or wipe the lab.

This helper only stops the proof node when --stop is used with its explicit guard flag. It never wipes or deletes CML labs.
`);
}
