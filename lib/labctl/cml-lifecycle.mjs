import {
  authenticate,
  cmlConfigFromEnv,
  createLab,
  createLink,
  createNode,
  getConsoleLog,
  getLabElementState,
  getLabLayer3Addresses,
  getLabLinks,
  getLabNodes,
  getLabState,
  getLabs,
  getNodeDefinitions,
  getNodeInterfaces,
  resolveNodeDefinitionId,
  startLab,
  stopLab,
  updateNode,
  wipeLab,
} from "./cml-client.mjs";
import { collectConsoleState } from "./cml-console.mjs";
import { gradeReadResult } from "./cml-grade.mjs";
import { renderLifecyclePlan } from "./cml-renderer.mjs";
import { getRegisteredLab, registerLab } from "./registry.mjs";

export const LABCTL_MUTATION_FLAG = "YES_LABCTL_CML";
export const LABCTL_WIPE_FLAG = "YES_WIPE_REGISTRY_LAB";

const OWNER = "ccna-study-labctl";
const DEFAULT_WAIT_TIMEOUT_MS = 10 * 60 * 1000;

export async function upCmlLab(manifest, options = {}) {
  requireMutationAllowed(options.env);
  const context = await authenticatedContext(options.env);
  const existing = getRegisteredManifestLab(manifest, options);

  if (existing) {
    await syncRegisteredNodeConfigurations(context, manifest, existing, options);
    await startIfNeeded(context, existing.lab_id);
    const state = await waitForExpectedNodes(context, existing.lab_id, Object.values(existing.nodes || {}).map((node) => node.id), options);
    registerLab({ ...existing, status: "started", last_started_at: new Date().toISOString() }, options);
    return { action: "started-existing", lab: existing, state };
  }

  await assertNoUnownedLabConflict(context, manifest.title);

  const definitions = await getNodeDefinitions(context.config, context.token);
  const plan = renderLifecyclePlan(manifest);
  const labResponse = await createLab(context.config, context.token, plan.lab);
  const labId = requiredId(labResponse, "CML created a lab but did not return an ID.");
  let entry = registerLab(makeRegistryEntry(manifest, labId, "creating"), options);

  for (const nodePlan of plan.nodes) {
    const payload = {
      ...nodePlan.payload,
      node_definition: resolveNodeDefinitionId(definitions, nodePlan.payload.node_definition),
    };
    const nodeResponse = await createNode(context.config, context.token, labId, payload, { populateInterfaces: true });
    const nodeId = requiredId(nodeResponse, `CML created node ${nodePlan.local_id} but did not return an ID.`);
    const interfaces = normalizeInterfaces(
      await getNodeInterfaces(context.config, context.token, labId, nodeId, { data: true })
    );
    entry = registerLab(
      {
        ...entry,
        nodes: {
          ...(entry.nodes || {}),
          [nodePlan.local_id]: {
            id: nodeId,
            label: payload.label,
            node_definition: payload.node_definition,
            interfaces,
          },
        },
      },
      options
    );
  }

  const usedInterfaces = new Set();
  const links = [];
  for (const link of manifest.links) {
    const src = selectNextInterface(entry.nodes?.[link.a], usedInterfaces);
    const dst = selectNextInterface(entry.nodes?.[link.b], usedInterfaces);
    const linkResponse = await createLink(context.config, context.token, labId, {
      src_int: src.id,
      dst_int: dst.id,
    });
    links.push({
      id: link.id,
      cml_id: requiredId(linkResponse, `CML created link ${link.id} but did not return an ID.`),
      endpoints: [
        { node: link.a, interface_id: src.id, interface_label: src.label },
        { node: link.b, interface_id: dst.id, interface_label: dst.label },
      ],
    });
    markInterfaceConnected(entry, link.a, src.id);
    markInterfaceConnected(entry, link.b, dst.id);
  }

  entry = registerLab({ ...entry, links, status: "created" }, options);
  await startLab(context.config, context.token, labId);
  const state = await waitForExpectedNodes(context, labId, Object.values(entry.nodes || {}).map((node) => node.id), options);
  entry = registerLab({ ...entry, status: "started", last_started_at: new Date().toISOString() }, options);
  return { action: "created-and-started", lab: entry, state };
}

export async function downCmlLab(manifest, options = {}) {
  requireMutationAllowed(options.env);
  const entry = requireRegisteredManifestLab(manifest, options);
  const context = await authenticatedContext(options.env);
  await stopLab(context.config, context.token, entry.lab_id);
  const state = await waitForStoppedLab(context, entry.lab_id, options);
  const updated = registerLab({ ...entry, status: "stopped", last_stopped_at: new Date().toISOString() }, options);
  return { action: "stopped", lab: updated, state };
}

export async function statusCmlLab(manifest, options = {}) {
  const entry = getRegisteredManifestLab(manifest, options);
  if (!entry) return { action: "status", registered: false, lab: localLabSummary(manifest) };
  const context = await authenticatedContext(options.env);
  return {
    action: "status",
    registered: true,
    lab: entry,
    state: await getLabState(context.config, context.token, entry.lab_id),
    elements: await getLabElementState(context.config, context.token, entry.lab_id),
  };
}

export async function readCmlLab(manifest, options = {}) {
  const entry = requireRegisteredManifestLab(manifest, options);
  const context = await authenticatedContext(options.env);
  const [state, elements, nodes, links, layer3] = await Promise.all([
    getLabState(context.config, context.token, entry.lab_id),
    getLabElementState(context.config, context.token, entry.lab_id),
    getLabNodes(context.config, context.token, entry.lab_id, { data: true, excludeConfigurations: true }),
    getLabLinks(context.config, context.token, entry.lab_id, { data: true }),
    safeLayer3Addresses(context, entry.lab_id),
  ]);
  const consoles = [];
  for (const [localId, node] of Object.entries(entry.nodes || {})) {
    consoles.push({
      node: localId,
      node_id: node.id,
      tail: await safeConsoleTail(context, entry.lab_id, node.id),
    });
  }
  const command_state = await safeConsoleCommandState(context, manifest, entry, options);
  const devices = buildDeviceSummaries(entry, nodes, elements, layer3, links, command_state);
  return { action: "read", lab: entry, state, elements, nodes, links, layer3, devices, consoles, command_state };
}

export async function gradeCmlLab(manifest, options = {}) {
  const readResult = await readCmlLab(manifest, options);
  return gradeReadResult(readResult, manifest);
}

export function requireMutationAllowed(env = process.env) {
  if ((env || process.env).CCNA_LABCTL_ALLOW_MUTATION !== LABCTL_MUTATION_FLAG) {
    throw userError(`Refusing CML mutation. Set CCNA_LABCTL_ALLOW_MUTATION=${LABCTL_MUTATION_FLAG} for labctl up/down.`);
  }
}

export function normalizeInterfaces(data) {
  const source = Array.isArray(data) ? data : data?.interfaces;
  if (!Array.isArray(source)) return [];
  return source
    .map((item) => (typeof item === "string" ? { id: item } : item))
    .filter((item) => item && typeof item === "object" && item.id)
    .map((item) => ({
      id: item.id,
      label: item.label || item.id,
      slot: Number.isInteger(item.slot) ? item.slot : null,
      type: item.type || "physical",
      is_connected: Boolean(item.is_connected),
    }))
    .sort(compareInterfaces);
}

export function selectNextInterface(nodeEntry, usedInterfaces = new Set()) {
  if (!nodeEntry) throw userError("Cannot select an interface for a missing node registry entry.");
  const match = (nodeEntry.interfaces || []).find((intf) => {
    return intf.type !== "loopback" && !intf.is_connected && !usedInterfaces.has(intf.id);
  });
  if (!match) throw userError(`Node ${nodeEntry.label || nodeEntry.id || "(unknown)"} has no unused physical interfaces.`);
  usedInterfaces.add(match.id);
  return match;
}

export function normalizeLabs(data) {
  const source = Array.isArray(data) ? data : data?.labs;
  if (!Array.isArray(source)) return [];
  return source.map((item) => {
    if (typeof item === "string") return { id: item, title: item };
    const objectValue = item && typeof item === "object" && !Array.isArray(item) ? item : {};
    return {
      id: firstString(objectValue.id, objectValue.lab_id, objectValue.uuid),
      title: firstString(objectValue.title, objectValue.lab_title, objectValue.name),
      raw: objectValue,
    };
  });
}

function makeRegistryEntry(manifest, labId, status) {
  return {
    id: manifest.id,
    name: manifest.title,
    lab_id: labId,
    created_by: OWNER,
    created_at: new Date().toISOString(),
    status,
    nodes: {},
    links: [],
  };
}

function getRegisteredManifestLab(manifest, options = {}) {
  return getRegisteredLab(manifest.id, options) || getRegisteredLab(manifest.title, options);
}

function requireRegisteredManifestLab(manifest, options = {}) {
  const entry = getRegisteredManifestLab(manifest, options);
  if (!entry) {
    throw userError(`No registry entry for ${manifest.id}. Refusing to touch a CML lab that labctl did not create.`);
  }
  return entry;
}

async function authenticatedContext(env = process.env) {
  const config = cmlConfigFromEnv(env);
  const token = await authenticate(config);
  return { config, token };
}

async function assertNoUnownedLabConflict(context, labTitle) {
  const labs = normalizeLabs(await getLabs(context.config, context.token, { withData: true }));
  const conflict = labs.find((lab) => lab.title === labTitle);
  if (conflict) {
    throw userError(`A visible CML lab named "${labTitle}" already exists but is not in .labctl/cml-labs.json.`);
  }
}

async function syncRegisteredNodeConfigurations(context, manifest, entry, options = {}) {
  try {
    await patchRegisteredNodeConfigurations(context, manifest, entry);
  } catch (error) {
    if (!isConfigStateError(error)) throw error;
    if ((options.env || process.env).CCNA_LABCTL_ALLOW_WIPE !== LABCTL_WIPE_FLAG) {
      throw userError(
        `CML requires a wipe before updating startup config for ${entry.name}. Set CCNA_LABCTL_ALLOW_WIPE=${LABCTL_WIPE_FLAG} to wipe this registry-owned lab, then rerun up.`
      );
    }
    await wipeLab(context.config, context.token, entry.lab_id);
    await patchRegisteredNodeConfigurations(context, manifest, entry);
  }
}

async function patchRegisteredNodeConfigurations(context, manifest, entry) {
  for (const node of manifest.nodes || []) {
    if (!node.configuration) continue;
    const registered = entry.nodes?.[node.id];
    if (!registered?.id) throw userError(`Registered lab is missing node ${node.id}; refusing partial config sync.`);
    await updateNode(context.config, context.token, entry.lab_id, registered.id, {
      configuration: node.configuration,
    });
  }
}

function isConfigStateError(error) {
  return /cannot modify node|attributes configuration|state stopped/i.test(error?.message || String(error));
}

async function startIfNeeded(context, labId) {
  const state = await getLabState(context.config, context.token, labId);
  if (/started|booted|running/i.test(JSON.stringify(state))) return;
  await startLab(context.config, context.token, labId);
}

async function waitForExpectedNodes(context, labId, nodeIds, options = {}) {
  const expected = new Set(nodeIds.filter(Boolean));
  const deadline = Date.now() + (options.waitTimeoutMs || DEFAULT_WAIT_TIMEOUT_MS);
  let latest = null;
  while (Date.now() < deadline) {
    latest = await getLabNodes(context.config, context.token, labId, { data: true, excludeConfigurations: true });
    if (expected.size === 0 || expectedNodesStarted(latest, expected)) return latest;
    await delay(options.pollMs || 15000);
  }
  return latest;
}

async function waitForStoppedLab(context, labId, options = {}) {
  const deadline = Date.now() + (options.waitTimeoutMs || 5 * 60 * 1000);
  let latest = null;
  while (Date.now() < deadline) {
    latest = await getLabState(context.config, context.token, labId);
    if (/stopped|defined|false/i.test(JSON.stringify(latest))) return latest;
    await delay(options.pollMs || 10000);
  }
  return latest;
}

function expectedNodesStarted(data, expected) {
  const nodes = Array.isArray(data) ? data : [];
  const started = new Set();
  for (const node of nodes) {
    const nodeId = node?.id;
    if (!expected.has(nodeId)) continue;
    const stateText = JSON.stringify(node?.state ?? node).toLowerCase();
    if (/booted|running/.test(stateText)) started.add(nodeId);
  }
  return started.size === expected.size;
}

async function safeConsoleTail(context, labId, nodeId) {
  try {
    const log = await getConsoleLog(context.config, context.token, labId, nodeId, { lines: 40 });
    return typeof log === "string" ? log : JSON.stringify(log, null, 2);
  } catch (error) {
    return `Console log unavailable: ${error.message}`;
  }
}

async function safeLayer3Addresses(context, labId) {
  try {
    return await getLabLayer3Addresses(context.config, context.token, labId);
  } catch (error) {
    return { unavailable: error.message };
  }
}

async function safeConsoleCommandState(context, manifest, entry, options = {}) {
  try {
    return await collectConsoleState(context.config, manifest, entry, options);
  } catch (error) {
    return [{ error: error.message }];
  }
}

function buildDeviceSummaries(entry, nodes, elements, layer3, links, commandState = []) {
  const cmlNodes = Array.isArray(nodes) ? nodes : [];
  const liveLinkedInterfaces = linkedInterfaceIds(links);
  const commandsByNode = new Map(
    commandState.filter((item) => item && item.node).map((item) => [item.node, item.commands || []])
  );
  return Object.entries(entry.nodes || {}).map(([localId, registered]) => {
    const live = cmlNodes.find((node) => node.id === registered.id) || {};
    return {
      id: localId,
      label: registered.label,
      node_id: registered.id,
      node_definition: live.node_definition || registered.node_definition,
      state: live.state || elements?.nodes?.[registered.id] || "unknown",
      boot_progress: live.boot_progress || "unknown",
      image_definition: live.operational?.image_definition || live.image_definition || "unknown",
      interfaces: summarizeRegisteredInterfaces(registered, elements, liveLinkedInterfaces),
      layer3: extractNodeLayer3(layer3, registered.id, registered.label),
      commands: commandsByNode.get(registered.label) || commandsByNode.get(localId) || [],
    };
  });
}

function summarizeRegisteredInterfaces(registered, elements, liveLinkedInterfaces = new Set()) {
  return (registered.interfaces || [])
    .filter((intf) => intf.type !== "loopback")
    .map((intf) => ({
      label: intf.label,
      id: intf.id,
      connected: Boolean(intf.is_connected || liveLinkedInterfaces.has(intf.id)),
      state: elements?.interfaces?.[intf.id] || "unknown",
    }));
}

function linkedInterfaceIds(links) {
  const ids = new Set();
  if (!Array.isArray(links)) return ids;
  for (const link of links) {
    for (const key of ["interface_a", "interface_b", "src_int", "dst_int"]) {
      if (typeof link?.[key] === "string") ids.add(link[key]);
    }
  }
  return ids;
}

function extractNodeLayer3(layer3, nodeId, label) {
  if (!layer3 || layer3.unavailable) return layer3;
  if (Array.isArray(layer3)) {
    return layer3.filter((item) => item?.node === nodeId || item?.node_id === nodeId || item?.node === label || item?.label === label);
  }
  if (typeof layer3 === "object") {
    return layer3[nodeId] || layer3[label] || [];
  }
  return [];
}

function localLabSummary(manifest) {
  return {
    id: manifest.id,
    name: manifest.title,
    nodes: manifest.nodes.length,
    links: manifest.links.length,
  };
}

function markInterfaceConnected(entry, localNodeId, interfaceId) {
  const interfaces = entry.nodes?.[localNodeId]?.interfaces || [];
  for (const intf of interfaces) {
    if (intf.id === interfaceId) intf.is_connected = true;
  }
}

function requiredId(response, message) {
  if (response?.id) return response.id;
  throw new Error(message);
}

function compareInterfaces(a, b) {
  const aSlot = a.slot === null ? Number.MAX_SAFE_INTEGER : a.slot;
  const bSlot = b.slot === null ? Number.MAX_SAFE_INTEGER : b.slot;
  if (aSlot !== bSlot) return aSlot - bSlot;
  return String(a.label).localeCompare(String(b.label), undefined, { numeric: true });
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function userError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}
