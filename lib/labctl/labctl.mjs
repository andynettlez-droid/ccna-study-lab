#!/usr/bin/env node

import process from "node:process";
import { inspect } from "node:util";
import {
  LABCTL_MUTATION_FLAG,
  LABCTL_WIPE_FLAG,
  downCmlLab,
  gradeCmlLab,
  readCmlLab,
  statusCmlLab,
  upCmlLab,
} from "./cml-lifecycle.mjs";
import { renderLifecyclePlan } from "./cml-renderer.mjs";
import { loadLabManifest, summarizeLabManifest } from "./lab-manifest.mjs";
import { getRegisteredLab } from "./registry.mjs";
import {
  cmlConfigFromEnv,
  formatBaseUrl,
  getInventory,
  getSystemInformation,
  isLocalSelfSignedCml,
} from "./cml-client.mjs";

const LIFECYCLE_COMMANDS = new Set(["up", "down", "status", "solve", "grade", "read"]);

main().catch((error) => {
  console.error(`labctl failed: ${sanitizeError(error)}`);
  process.exitCode = error.exitCode || 1;
});

async function main() {
  const { command, target, dryRun, json } = parseCommandLine(process.argv.slice(2));

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "cml-status") {
    await cmlStatus();
    return;
  }

  if (command === "cml-inventory") {
    await cmlInventory();
    return;
  }

  if (command === "gates") {
    printGates();
    return;
  }

  if (command === "plan") {
    planLab(target, { json });
    return;
  }

  if (LIFECYCLE_COMMANDS.has(command)) {
    await lifecycle(command, target, { dryRun, json });
    return;
  }

  throw userError(`Unknown command: ${command}`);
}

function parseCommandLine(argv) {
  const options = { dryRun: false, json: false };
  const positional = [];
  for (const arg of argv) {
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--json") options.json = true;
    else positional.push(arg);
  }
  if (positional.length > 2) throw userError(`Unexpected arguments: ${positional.slice(2).join(" ")}`);
  return { command: positional[0], target: positional[1], dryRun: options.dryRun, json: options.json };
}

async function cmlStatus() {
  const config = cmlConfigFromEnv();
  console.log(`CML: ${formatBaseUrl(config.baseUrl)}`);
  if (isLocalSelfSignedCml(config.baseUrl)) {
    console.log("TLS: accepting local CML self-signed certificate for 192.168.133.132 only");
  }
  const info = await getSystemInformation(config);
  console.log(`Reachable: yes`);
  console.log(`Ready: ${String(info?.ready ?? "unknown")}`);
  console.log(`Version: ${info?.version || "unknown"}`);
}

async function cmlInventory() {
  const inventory = await getInventory();
  console.log(`Node definitions: ${inventory.definitions.length}`);
  console.log(`IOL: ${inventory.iol ? `present (${inventory.iol.id})` : "missing"}`);
  console.log(`IOL-L2: ${inventory.iolL2 ? `present (${inventory.iolL2.id})` : "missing"}`);
  console.log(`Labs visible: ${countCollection(inventory.labs)}`);
}

function planLab(target, options = {}) {
  if (!target) throw userError("Missing lab name. Usage: labctl plan <lab>");
  const { manifest, manifestPath } = loadLabManifest(target);
  if (options.json) {
    console.log(JSON.stringify(renderLifecyclePlan(manifest), null, 2));
    return;
  }
  console.log(summarizeLabManifest(manifest));
  console.log(`Manifest: ${manifestPath}`);
  const registered = getRegisteredLab(target);
  console.log(`Registry: ${registered ? `registered (${registered.lab_id})` : "not registered"}`);
}

async function lifecycle(command, target, options = {}) {
  if (!target) throw userError(`Missing lab name. Usage: labctl ${command} <lab>`);
  const { manifest } = loadLabManifest(target);
  if (options.dryRun) {
    console.log(`Dry run: labctl ${command} ${target}`);
    console.log(summarizeLabManifest(manifest));
    console.log("No CML API mutation was performed.");
    console.log(`Real up/down require CML credentials and CCNA_LABCTL_ALLOW_MUTATION=${LABCTL_MUTATION_FLAG}.`);
    return;
  }

  if (command === "up") {
    printResult(await upCmlLab(manifest), options);
    return;
  }

  if (command === "down") {
    printResult(await downCmlLab(manifest), options);
    return;
  }

  if (command === "status") {
    printResult(await statusCmlLab(manifest), options);
    return;
  }

  if (command === "read") {
    printResult(await readCmlLab(manifest), options);
    return;
  }

  if (command === "grade") {
    printResult(await gradeCmlLab(manifest), options);
    return;
  }

  throw userError(`labctl ${command} ${target} is planned for Phase 2 and is not implemented yet.`);
}

function printGates() {
  console.log("Current gates:");
  console.log("- Phase 0.1: green");
  console.log("- Phase 0.2: green; CML-Free booted one IOL-L2 node with BOOTED state evidence");
  console.log("- Phase 1: wiring CML lifecycle through labctl with local registry ownership checks");
  console.log(`- Mutating commands require CCNA_LABCTL_ALLOW_MUTATION=${LABCTL_MUTATION_FLAG}`);
  console.log(`- Startup-config rebuilds may require CCNA_LABCTL_ALLOW_WIPE=${LABCTL_WIPE_FLAG} for registry-owned labs`);
  console.log("- down is stop-only; delete remains intentionally absent");
}

function countCollection(data) {
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === "object") {
    if (Array.isArray(data.labs)) return data.labs.length;
    return Object.keys(data).length;
  }
  return 0;
}

function printResult(result, options = {}) {
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.action === "created-and-started") {
    console.log(`Created and started ${result.lab.name} (${result.lab.lab_id})`);
    printLabInventory(result.lab);
    return;
  }

  if (result.action === "started-existing") {
    console.log(`Started registered lab ${result.lab.name} (${result.lab.lab_id})`);
    printLabInventory(result.lab);
    return;
  }

  if (result.action === "stopped") {
    console.log(`Stopped registered lab ${result.lab.name} (${result.lab.lab_id})`);
    console.log("The lab was not wiped or deleted.");
    return;
  }

  if (result.action === "status" && !result.registered) {
    console.log(`Lab ${result.lab.id} is not registered in .labctl/cml-labs.json`);
    console.log(`Planned nodes: ${result.lab.nodes}`);
    console.log(`Planned links: ${result.lab.links}`);
    return;
  }

  if (result.action === "status") {
    console.log(`Lab ${result.lab.name} (${result.lab.lab_id})`);
    console.log(`Registry status: ${result.lab.status || "unknown"}`);
    console.log(`CML state: ${compactInspect(result.state)}`);
    console.log(`Elements: ${compactInspect(result.elements)}`);
    return;
  }

  if (result.action === "read") {
    console.log(`Lab ${result.lab.name} (${result.lab.lab_id})`);
    console.log(`CML state: ${compactInspect(result.state)}`);
    console.log(`Nodes: ${Array.isArray(result.nodes) ? result.nodes.length : "unknown"}`);
    console.log(`Links: ${Array.isArray(result.links) ? result.links.length : "unknown"}`);
    for (const device of result.devices || []) {
      console.log(`\n[${device.id}] ${device.node_definition} ${device.state} (${device.image_definition})`);
      for (const intf of device.interfaces || []) {
        console.log(`  - ${intf.label}: ${intf.state}${intf.connected ? " linked" : ""}`);
      }
      if (device.layer3 && JSON.stringify(device.layer3) !== "[]") {
        console.log(`  L3: ${compactInspect(device.layer3)}`);
      }
      for (const command of device.commands || []) {
        console.log(`  $ ${command.command}`);
        if (Object.keys(command.parsed || {}).length) {
          console.log(`    ${compactInspect(command.parsed)}`);
        } else {
          console.log(String(command.output || "").split(/\r?\n/).slice(0, 8).map((line) => `    ${line}`).join("\n"));
        }
      }
    }
    for (const consoleTail of result.consoles || []) {
      console.log(`\n[${consoleTail.node}] console tail`);
      console.log(String(consoleTail.tail || "").split(/\r?\n/).slice(-12).join("\n"));
    }
    return;
  }

  if (result.action === "grade") {
    console.log(`Lab ${result.lab.name} (${result.lab.lab_id})`);
    console.log(`Grade: ${result.passed ? "PASS" : "FAIL"} - ${result.summary}`);
    for (const check of result.checks || []) {
      console.log(`  ${check.pass ? "PASS" : "FAIL"} ${check.id}: ${check.message}`);
    }
    if (!result.passed) process.exitCode = 1;
    return;
  }

  console.log(compactInspect(result));
}

function printLabInventory(lab) {
  const nodes = Object.entries(lab.nodes || {});
  console.log(`Nodes: ${nodes.length}`);
  for (const [localId, node] of nodes) {
    console.log(`  - ${localId}: ${node.node_definition} (${node.id})`);
  }
  console.log(`Links: ${(lab.links || []).length}`);
  for (const link of lab.links || []) {
    const endpoints = (link.endpoints || []).map((endpoint) => `${endpoint.node}:${endpoint.interface_label}`).join(" <-> ");
    console.log(`  - ${link.id}: ${endpoints}`);
  }
}

function compactInspect(value) {
  return inspect(value, { depth: 4, breakLength: 120, colors: false, compact: true });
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

function printHelp() {
  console.log(`
labctl - stable lab command surface

Usage:
  node lib/labctl/labctl.mjs cml-status
  node lib/labctl/labctl.mjs cml-inventory
  node lib/labctl/labctl.mjs gates
  node lib/labctl/labctl.mjs plan <lab>
  node lib/labctl/labctl.mjs plan <lab> --json
  node lib/labctl/labctl.mjs up <lab>
  node lib/labctl/labctl.mjs up <lab> --dry-run
  node lib/labctl/labctl.mjs down <lab>
  node lib/labctl/labctl.mjs status <lab>
  node lib/labctl/labctl.mjs solve <lab>
  node lib/labctl/labctl.mjs grade <lab>
  node lib/labctl/labctl.mjs read <lab>

Status:
  cml-status works without credentials.
  cml-inventory requires CML_USERNAME and CML_PASSWORD.
  plan and --dry-run lifecycle commands read local manifests only.
  up/down require CML_USERNAME, CML_PASSWORD, and CCNA_LABCTL_ALLOW_MUTATION=${LABCTL_MUTATION_FLAG}.
  up may also require CCNA_LABCTL_ALLOW_WIPE=${LABCTL_WIPE_FLAG} when changing startup config on a stopped registry-owned lab.
  status/read/grade require CML_USERNAME and CML_PASSWORD after a lab is registered.
  solve is planned for Phase 2.
`);
}
