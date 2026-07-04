import fs from "node:fs";
import path from "node:path";

const MANIFEST_FILE = "cml-lab.json";
const SUPPORTED_SCHEMA = "ccna-study.cml-lab.v1";

export function loadLabManifest(labName, options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const manifestPath = path.resolve(rootDir, "topologies", labName, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    throw userError(`No CML lab manifest found for "${labName}" at ${relativePath(rootDir, manifestPath)}.`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  validateLabManifest(manifest, labName);
  return { manifest, manifestPath };
}

export function validateLabManifest(manifest, expectedId = "") {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw userError("Lab manifest must be a JSON object.");
  }
  if (manifest.schema !== SUPPORTED_SCHEMA) {
    throw userError(`Unsupported lab manifest schema: ${manifest.schema || "(missing)"}.`);
  }
  if (!manifest.id || typeof manifest.id !== "string") throw userError("Lab manifest is missing string id.");
  if (expectedId && manifest.id !== expectedId) {
    throw userError(`Lab manifest id "${manifest.id}" does not match requested lab "${expectedId}".`);
  }
  if (!manifest.title || typeof manifest.title !== "string") throw userError("Lab manifest is missing string title.");
  if (manifest.provider !== "cml-free") throw userError(`Unsupported provider: ${manifest.provider || "(missing)"}.`);
  if (!Array.isArray(manifest.nodes) || manifest.nodes.length === 0) throw userError("Lab manifest must define at least one node.");
  if (!Array.isArray(manifest.links)) throw userError("Lab manifest links must be an array.");

  const maxNodes = Number(manifest.limits?.maxCountedNodes || 5);
  if (manifest.nodes.length > maxNodes) {
    throw userError(`Lab defines ${manifest.nodes.length} nodes, above the limit of ${maxNodes}.`);
  }

  const ids = new Set();
  for (const node of manifest.nodes) {
    validateNode(node);
    if (ids.has(node.id)) throw userError(`Duplicate node id: ${node.id}`);
    ids.add(node.id);
  }

  const linkIds = new Set();
  for (const link of manifest.links) {
    validateLink(link, ids);
    if (linkIds.has(link.id)) throw userError(`Duplicate link id: ${link.id}`);
    linkIds.add(link.id);
  }

  validateRules(manifest.validate, ids);
}

export function summarizeLabManifest(manifest) {
  return [
    `Lab: ${manifest.id}`,
    `Title: ${manifest.title}`,
    `Provider: ${manifest.provider}`,
    `Nodes: ${manifest.nodes.length}/${manifest.limits?.maxCountedNodes || 5}`,
    ...manifest.nodes.map((node) => `  - ${node.id}: ${node.node_definition} (${node.role || "node"})`),
    `Links: ${manifest.links.length}`,
    ...manifest.links.map((link) => `  - ${link.id}: ${link.a} <-> ${link.b}`),
    `Gate: ${manifest.phaseGate?.requires || "none"}`,
  ].join("\n");
}

function validateNode(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) throw userError("Each node must be an object.");
  for (const key of ["id", "label", "node_definition"]) {
    if (!node[key] || typeof node[key] !== "string") throw userError(`Node is missing string ${key}.`);
  }
  if (!/^[a-z][a-z0-9-]*$/i.test(node.id)) throw userError(`Invalid node id: ${node.id}`);
  const definition = node.node_definition.toLowerCase();
  if (!["iol", "iol-l2"].includes(definition)) {
    throw userError(`Unsupported smoke node definition for ${node.id}: ${node.node_definition}`);
  }
  for (const key of ["x", "y"]) {
    if (!Number.isInteger(node[key])) throw userError(`Node ${node.id} is missing integer ${key}.`);
  }
  if (node.configuration !== undefined && typeof node.configuration !== "string") {
    throw userError(`Node ${node.id} configuration must be a string when present.`);
  }
  if (node.read_commands !== undefined) {
    if (!Array.isArray(node.read_commands) || node.read_commands.some((command) => typeof command !== "string" || !command.trim())) {
      throw userError(`Node ${node.id} read_commands must be a list of non-empty strings when present.`);
    }
  }
}

function validateLink(link, nodeIds) {
  if (!link || typeof link !== "object" || Array.isArray(link)) throw userError("Each link must be an object.");
  for (const key of ["id", "a", "b"]) {
    if (!link[key] || typeof link[key] !== "string") throw userError(`Link is missing string ${key}.`);
  }
  if (!nodeIds.has(link.a)) throw userError(`Link ${link.id} references unknown node ${link.a}.`);
  if (!nodeIds.has(link.b)) throw userError(`Link ${link.id} references unknown node ${link.b}.`);
  if (link.a === link.b) throw userError(`Link ${link.id} connects node ${link.a} to itself.`);
}

function validateRules(rules, nodeIds) {
  if (rules === undefined) return;
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) throw userError("Lab validate rules must be an object.");
  validateRuleArray(rules.interfaces, "validate.interfaces", ["node", "interface"]);
  validateRuleArray(rules.vlans, "validate.vlans", ["node", "vlan"]);
  validateRuleArray(rules.interface_status, "validate.interface_status", ["node", "port"]);
  validateRuleArray(rules.pings, "validate.pings", ["node", "target", "min_success_rate"]);

  for (const group of ["interfaces", "vlans", "interface_status", "pings"]) {
    for (const rule of rules[group] || []) {
      if (!nodeIds.has(rule.node)) throw userError(`${group} validation references unknown node ${rule.node}.`);
    }
  }
}

function validateRuleArray(value, name, requiredKeys) {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw userError(`${name} must be an array.`);
  for (const rule of value) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw userError(`${name} entries must be objects.`);
    for (const key of requiredKeys) {
      if (rule[key] === undefined || rule[key] === "") throw userError(`${name} entry is missing ${key}.`);
    }
  }
}

function relativePath(rootDir, targetPath) {
  return path.relative(rootDir, targetPath) || targetPath;
}

function userError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}
