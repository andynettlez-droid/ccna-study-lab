import fs from "node:fs";
import path from "node:path";

const REGISTRY_DIR = ".labctl";
const REGISTRY_FILE = "cml-labs.json";
const OWNER = "ccna-study-labctl";

export function registryPath(options = {}) {
  const rootDir = options.rootDir || process.env.LABCTL_REGISTRY_ROOT || process.cwd();
  return path.resolve(rootDir, REGISTRY_DIR, REGISTRY_FILE);
}

export function readRegistry(options = {}) {
  const filePath = registryPath(options);
  if (!fs.existsSync(filePath)) return { version: 1, owner: OWNER, labs: [] };
  const registry = JSON.parse(fs.readFileSync(filePath, "utf8"));
  validateRegistry(registry);
  return registry;
}

export function writeRegistry(registry, options = {}) {
  validateRegistry(registry);
  const filePath = registryPath(options);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
}

export function getRegisteredLab(labName, options = {}) {
  const registry = readRegistry(options);
  return registry.labs.find((lab) => lab.name === labName || lab.id === labName) || null;
}

export function registerLab(entry, options = {}) {
  validateRegistryEntry(entry);
  const registry = readRegistry(options);
  const existingIndex = registry.labs.findIndex((lab) => lab.name === entry.name || lab.lab_id === entry.lab_id);
  const nextEntry = {
    ...entry,
    created_by: entry.created_by || OWNER,
    created_at: entry.created_at || new Date().toISOString(),
  };
  if (existingIndex >= 0) registry.labs[existingIndex] = nextEntry;
  else registry.labs.push(nextEntry);
  writeRegistry(registry, options);
  return nextEntry;
}

export function unregisterLab(labNameOrId, options = {}) {
  const registry = readRegistry(options);
  const before = registry.labs.length;
  registry.labs = registry.labs.filter((lab) => lab.name !== labNameOrId && lab.id !== labNameOrId && lab.lab_id !== labNameOrId);
  writeRegistry(registry, options);
  return before - registry.labs.length;
}

function validateRegistry(registry) {
  if (!registry || typeof registry !== "object" || Array.isArray(registry)) throw userError("Registry must be a JSON object.");
  if (registry.version !== 1) throw userError(`Unsupported registry version: ${registry.version}`);
  if (registry.owner !== OWNER) throw userError(`Unexpected registry owner: ${registry.owner || "(missing)"}`);
  if (!Array.isArray(registry.labs)) throw userError("Registry labs must be an array.");
  for (const entry of registry.labs) validateRegistryEntry(entry);
}

function validateRegistryEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw userError("Registry entry must be an object.");
  for (const key of ["id", "name", "lab_id"]) {
    if (!entry[key] || typeof entry[key] !== "string") throw userError(`Registry entry is missing string ${key}.`);
  }
  if (entry.created_by && entry.created_by !== OWNER) throw userError(`Registry entry has unexpected owner: ${entry.created_by}`);
}

function userError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}
