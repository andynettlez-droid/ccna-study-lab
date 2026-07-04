#!/usr/bin/env node

import http from "node:http";
import https from "node:https";
import process from "node:process";

const DEFAULT_BASE_URL = "https://192.168.133.132";
const LOCAL_CML_SELF_SIGNED_HOST = "192.168.133.132";
const REQUEST_TIMEOUT_MS = 15000;

const ALLOWED_ENDPOINTS = new Set([
  "GET /api/v0/system_information",
  "POST /api/v0/authenticate",
  "GET /api/v0/node_definitions",
  "GET /api/v0/labs",
]);

main().catch((error) => {
  console.error(`CML smoke check failed: ${sanitizeError(error)}`);
  process.exitCode = error.exitCode || 1;
});

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw userError(
      "Refusing to run with NODE_TLS_REJECT_UNAUTHORIZED=0. This helper only bypasses TLS verification for the local CML appliance at 192.168.133.132."
    );
  }

  const baseUrl = parseBaseUrl(process.env.CML_BASE_URL || DEFAULT_BASE_URL);
  const modes = selectedModes(args);

  printHeader(baseUrl, modes);

  if (modes.status) {
    await checkStatus(baseUrl);
  }

  if (modes.inventory) {
    await checkInventory(baseUrl, args.inventoryExplicit);
  }
}

function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (isMutationArg(arg)) {
      throw userError(
        `Refusing "${arg}". This smoke helper is read-only: it will not create, start, stop, or delete CML labs.`
      );
    }

    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--status") args.status = true;
    else if (arg === "--inventory") {
      args.inventory = true;
      args.inventoryExplicit = true;
    } else if (arg === "--all") args.all = true;
    else throw userError(`Unknown option: ${arg}`);
  }
  return args;
}

function selectedModes(args) {
  if (args.all) return { status: true, inventory: true };
  if (args.status || args.inventory) {
    return { status: Boolean(args.status), inventory: Boolean(args.inventory) };
  }
  return { status: true, inventory: true };
}

function isMutationArg(arg) {
  return /(^|[-_])(create|start|stop|delete|destroy|remove|wipe|launch|boot|shutdown)([-_]|$)/i.test(
    arg.replace(/^--?/, "")
  );
}

function parseBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw userError(`CML_BASE_URL is not a valid URL: ${value}`);
  }

  if (!["https:", "http:"].includes(url.protocol)) {
    throw userError(`CML_BASE_URL must use http or https, got ${url.protocol}`);
  }

  url.pathname = url.pathname.replace(/\/+$/, "");
  url.search = "";
  url.hash = "";
  return url;
}

function printHeader(baseUrl, modes) {
  console.log(`CML base URL: ${formatBaseUrl(baseUrl)}`);
  console.log(`Checks: ${Object.entries(modes).filter(([, enabled]) => enabled).map(([name]) => name).join(", ")}`);

  if (usesLocalSelfSignedBypass(baseUrl)) {
    console.log("TLS: accepting the local CML self-signed certificate for 192.168.133.132 only");
  } else if (baseUrl.protocol === "https:") {
    console.log("TLS: normal certificate verification");
  }
}

async function checkStatus(baseUrl) {
  const response = await cmlRequest(baseUrl, "/api/v0/system_information");
  console.log(`Status: reachable (HTTP ${response.statusCode})`);
  const summary = systemSummary(response.data);
  if (summary.length > 0) {
    console.log("System:");
    for (const [key, value] of summary) {
      console.log(`  ${key}: ${value}`);
    }
  }
}

async function checkInventory(baseUrl, inventoryExplicit) {
  if (baseUrl.protocol !== "https:") {
    throw userError("Refusing to send CML_USERNAME/CML_PASSWORD over a non-HTTPS CML_BASE_URL.");
  }

  const username = process.env.CML_USERNAME || "";
  const password = process.env.CML_PASSWORD || "";
  if (!username || !password) {
    const message = "Inventory: skipped (set CML_USERNAME and CML_PASSWORD to authenticate)";
    if (inventoryExplicit) throw userError(message);
    console.log(message);
    return;
  }

  const token = await authenticate(baseUrl, username, password);
  const [nodeDefinitions, labs] = await Promise.all([
    cmlRequest(baseUrl, "/api/v0/node_definitions", { token }),
    cmlRequest(baseUrl, "/api/v0/labs", { token }),
  ]);

  const definitions = normalizeNodeDefinitions(nodeDefinitions.data);
  const iol = findNodeDefinition(definitions, "iol");
  const iolL2 = findNodeDefinition(definitions, "iol-l2");

  console.log("Inventory: authenticated");
  console.log(`Node definitions: ${definitions.length}`);
  console.log(formatDefinitionPresence("IOL", iol));
  console.log(formatDefinitionPresence("IOL-L2", iolL2));
  console.log(`Labs visible: ${countCollection(labs.data)}`);
}

async function authenticate(baseUrl, username, password) {
  const response = await cmlRequest(baseUrl, "/api/v0/authenticate", {
    method: "POST",
    body: { username, password },
  });
  const token = extractToken(response.data);
  if (!token) {
    throw new Error("Authentication succeeded but no token was found in the response.");
  }
  return token;
}

async function cmlRequest(baseUrl, pathName, options = {}) {
  const method = options.method || "GET";
  assertAllowedEndpoint(method, pathName);

  const url = buildApiUrl(baseUrl, pathName);
  const body = options.body === undefined ? null : JSON.stringify(options.body);
  const headers = {
    Accept: "application/json",
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
  };

  const requestOptions = {
    method,
    headers,
    timeout: REQUEST_TIMEOUT_MS,
    ...(usesLocalSelfSignedBypass(baseUrl) ? { rejectUnauthorized: false } : {}),
  };

  const transport = url.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const request = transport.request(url, requestOptions, (response) => {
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

        reject(
          new Error(
            `${method} ${url.pathname} returned HTTP ${result.statusCode}${httpErrorDetails(data, text)}`
          )
        );
      });
    });

    request.on("timeout", () => {
      request.destroy(new Error(`${method} ${url.pathname} timed out after ${REQUEST_TIMEOUT_MS} ms`));
    });
    request.on("error", reject);
    if (body) request.write(body);
    request.end();
  });
}

function assertAllowedEndpoint(method, pathName) {
  const key = `${method.toUpperCase()} ${pathName}`;
  if (!ALLOWED_ENDPOINTS.has(key)) {
    throw userError(`Refusing ${key}. This helper only allows CML status, auth, node definition, and lab inventory checks.`);
  }
}

function usesLocalSelfSignedBypass(baseUrl) {
  return baseUrl.protocol === "https:" && baseUrl.hostname === LOCAL_CML_SELF_SIGNED_HOST;
}

function buildApiUrl(baseUrl, pathName) {
  const basePath = baseUrl.pathname === "/" ? "" : baseUrl.pathname.replace(/\/+$/, "");
  return new URL(`${basePath}${pathName}`, baseUrl.origin);
}

function formatBaseUrl(baseUrl) {
  const basePath = baseUrl.pathname === "/" ? "" : baseUrl.pathname;
  return `${baseUrl.origin}${basePath}`;
}

function parseJsonMaybe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function extractToken(data) {
  if (typeof data === "string") return data;
  if (!data || typeof data !== "object") return "";

  for (const key of ["token", "access_token", "bearer_token", "jwt"]) {
    if (typeof data[key] === "string" && data[key]) return data[key];
  }

  return "";
}

function systemSummary(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];

  const preferred = [
    "hostname",
    "product_name",
    "cml_version",
    "version",
    "controller_version",
    "build",
    "system_version",
  ];
  return preferred
    .filter((key) => data[key] !== undefined && data[key] !== null && data[key] !== "")
    .map((key) => [key, String(data[key])]);
}

function normalizeNodeDefinitions(data) {
  const entries = [];

  if (Array.isArray(data)) {
    for (const item of data) entries.push(definitionEntry("", item));
    return entries;
  }

  if (!data || typeof data !== "object") return entries;

  if (Array.isArray(data.node_definitions)) {
    for (const item of data.node_definitions) entries.push(definitionEntry("", item));
    return entries;
  }

  for (const [key, value] of Object.entries(data)) {
    entries.push(definitionEntry(key, value));
  }
  return entries;
}

function definitionEntry(key, value) {
  const objectValue = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const id = firstString(key, objectValue.id, objectValue.node_definition, objectValue.name, objectValue.label);
  const label = firstString(objectValue.label, objectValue.name, objectValue.description, id);
  return { id, label, raw: value };
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function findNodeDefinition(definitions, kind) {
  return definitions.find((definition) => {
    const values = searchableDefinitionValues(definition);
    if (kind === "iol-l2") {
      return values.some((value) =>
        value === "iol-l2" || value === "iol_l2" || value === "ioll2" || value.includes("iol-l2") ||
        value.includes("iol l2") || value.includes("ioll2")
      );
    }
    return values.some((value) => value === "iol" || (/\biol\b/.test(value) && !/(l2|layer 2|switch)/.test(value)));
  });
}

function searchableDefinitionValues(definition) {
  const values = new Set([definition.id, definition.label]);
  if (definition.raw && typeof definition.raw === "object" && !Array.isArray(definition.raw)) {
    for (const key of ["id", "node_definition", "name", "label", "description"]) {
      if (typeof definition.raw[key] === "string") values.add(definition.raw[key]);
    }
  }
  return [...values].filter(Boolean).map((value) => value.toLowerCase());
}

function formatDefinitionPresence(label, definition) {
  if (!definition) return `${label}: missing`;
  return `${label}: present${definition.id ? ` (${definition.id})` : ""}`;
}

function countCollection(data) {
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === "object") {
    if (Array.isArray(data.labs)) return data.labs.length;
    return Object.keys(data).length;
  }
  return 0;
}

function httpErrorDetails(data, text) {
  const detail =
    data && typeof data === "object"
      ? data.description || data.message || data.error || JSON.stringify(data)
      : text;
  const compact = String(detail || "").replace(/\s+/g, " ").trim();
  return compact ? `: ${compact.slice(0, 500)}` : "";
}

function userError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}

function sanitizeError(error) {
  let message = error?.message || String(error);
  for (const secret of [process.env.CML_PASSWORD, process.env.CML_USERNAME]) {
    if (secret) message = message.replaceAll(secret, "[hidden]");
  }
  return message;
}

function printHelp() {
  console.log(`
Safe CML API smoke helper.

Usage:
  node 06-tools/cml/cml-smoke.mjs [--status | --inventory | --all]

Environment:
  CML_BASE_URL    Defaults to ${DEFAULT_BASE_URL}
  CML_USERNAME    Required for --inventory
  CML_PASSWORD    Required for --inventory

Behavior:
  --status      GET /api/v0/system_information without credentials
  --inventory   POST /api/v0/authenticate, then GET /api/v0/node_definitions and /api/v0/labs
  --all         Run both checks

This helper refuses create/start/stop/delete-style commands and only allows the four safe endpoints above.
`);
}
