import http from "node:http";
import https from "node:https";

const DEFAULT_BASE_URL = "https://192.168.133.132";
const LOCAL_CML_HOST = "192.168.133.132";
const REQUEST_TIMEOUT_MS = 15000;

export function cmlConfigFromEnv(env = process.env) {
  return {
    baseUrl: parseBaseUrl(env.CML_BASE_URL || DEFAULT_BASE_URL),
    username: env.CML_USERNAME || "",
    password: env.CML_PASSWORD || "",
  };
}

export async function getSystemInformation(config = cmlConfigFromEnv()) {
  const response = await cmlRequest(config.baseUrl, "/api/v0/system_information");
  return response.data;
}

export async function getInventory(config = cmlConfigFromEnv()) {
  if (config.baseUrl.protocol !== "https:") {
    throw userError("Refusing to send CML credentials over a non-HTTPS CML_BASE_URL.");
  }
  if (!config.username || !config.password) {
    throw userError("Set CML_USERNAME and CML_PASSWORD to read authenticated CML inventory.");
  }

  const token = await authenticate(config);
  const [nodeDefinitions, labs] = await Promise.all([
    getNodeDefinitions(config, token),
    getLabs(config, token),
  ]);

  const definitions = nodeDefinitions;
  return {
    definitions,
    labs,
    iol: findNodeDefinition(definitions, "iol"),
    iolL2: findNodeDefinition(definitions, "iol-l2"),
  };
}

export async function authenticate(config = cmlConfigFromEnv()) {
  if (config.baseUrl.protocol !== "https:") {
    throw userError("Refusing to send CML credentials over a non-HTTPS CML_BASE_URL.");
  }
  if (!config.username || !config.password) {
    throw userError("Set CML_USERNAME and CML_PASSWORD for authenticated CML API calls.");
  }
  const response = await cmlRequest(config.baseUrl, "/api/v0/authenticate", {
    method: "POST",
    body: { username: config.username, password: config.password },
  });
  const token = extractToken(response.data);
  if (!token) throw new Error("CML authentication succeeded but no token was returned.");
  return token;
}

export async function getNodeDefinitions(config, token) {
  const response = await cmlRequest(config.baseUrl, "/api/v0/node_definitions", { token });
  return normalizeNodeDefinitions(response.data);
}

export async function getLabs(config, token, options = {}) {
  const suffix = options.withData ? "?with_data=true" : "";
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs${suffix}`, { token });
  return response.data;
}

export async function getLab(config, token, labId) {
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}`, { token });
  return response.data;
}

export async function createLab(config, token, payload) {
  const response = await cmlRequest(config.baseUrl, "/api/v0/labs", {
    method: "POST",
    token,
    body: payload,
  });
  return response.data;
}

export async function startLab(config, token, labId) {
  await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/start`, {
    method: "PUT",
    token,
  });
}

export async function stopLab(config, token, labId) {
  await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/stop`, {
    method: "PUT",
    token,
  });
}

export async function wipeLab(config, token, labId) {
  await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/wipe`, {
    method: "PUT",
    token,
  });
}

export async function createNode(config, token, labId, payload, options = {}) {
  const suffix = options.populateInterfaces ? "?populate_interfaces=true" : "";
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/nodes${suffix}`, {
    method: "POST",
    token,
    body: payload,
  });
  return response.data;
}

export async function updateNode(config, token, labId, nodeId, payload) {
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/nodes/${nodeId}`, {
    method: "PATCH",
    token,
    body: payload,
  });
  return response.data;
}

export async function getLabNodes(config, token, labId, options = {}) {
  const params = new URLSearchParams();
  if (options.data) params.set("data", "true");
  if (options.excludeConfigurations) params.set("exclude_configurations", "true");
  const suffix = params.size ? `?${params.toString()}` : "";
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/nodes${suffix}`, { token });
  return response.data;
}

export async function getNodeInterfaces(config, token, labId, nodeId, options = {}) {
  const suffix = options.data ? "?data=true" : "";
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/nodes/${nodeId}/interfaces${suffix}`, { token });
  return response.data;
}

export async function createLink(config, token, labId, payload) {
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/links`, {
    method: "POST",
    token,
    body: payload,
  });
  return response.data;
}

export async function getLabLinks(config, token, labId, options = {}) {
  const suffix = options.data ? "?data=true" : "";
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/links${suffix}`, { token });
  return response.data;
}

export async function getLabState(config, token, labId) {
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/state`, { token });
  return response.data;
}

export async function getLabElementState(config, token, labId) {
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/lab_element_state`, { token });
  return response.data;
}

export async function getLabLayer3Addresses(config, token, labId) {
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/layer3_addresses`, { token });
  return response.data;
}

export async function getConsoleLog(config, token, labId, nodeId, options = {}) {
  const lines = Number.isInteger(options.lines) ? options.lines : 80;
  const response = await cmlRequest(config.baseUrl, `/api/v0/labs/${labId}/nodes/${nodeId}/consoles/0/log?lines=${lines}`, { token });
  return response.data;
}

export function resolveNodeDefinitionId(definitions, wanted) {
  const match = findNodeDefinition(definitions, wanted);
  if (!match) throw userError(`Could not find CML node definition for ${wanted}.`);
  return match.id;
}

export function isLocalSelfSignedCml(baseUrl) {
  return baseUrl.protocol === "https:" && baseUrl.hostname === LOCAL_CML_HOST;
}

export function formatBaseUrl(baseUrl) {
  const basePath = baseUrl.pathname === "/" ? "" : baseUrl.pathname;
  return `${baseUrl.origin}${basePath}`;
}

async function cmlRequest(baseUrl, pathName, options = {}) {
  const method = options.method || "GET";
  const url = buildApiUrl(baseUrl, pathName);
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
        ...(isLocalSelfSignedCml(baseUrl) ? { rejectUnauthorized: false } : {}),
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

function buildApiUrl(baseUrl, pathName) {
  const basePath = baseUrl.pathname === "/" ? "" : baseUrl.pathname.replace(/\/+$/, "");
  return new URL(`${basePath}${pathName}`, baseUrl.origin);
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

function normalizeNodeDefinitions(data) {
  if (Array.isArray(data)) return data.map((item) => definitionEntry("", item));
  if (!data || typeof data !== "object") return [];
  if (Array.isArray(data.node_definitions)) {
    return data.node_definitions.map((item) => definitionEntry("", item));
  }
  return Object.entries(data).map(([key, value]) => definitionEntry(key, value));
}

function definitionEntry(key, value) {
  const objectValue = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const id = firstString(key, objectValue.id, objectValue.node_definition, objectValue.name, objectValue.label);
  const label = firstString(objectValue.label, objectValue.name, objectValue.description, id);
  return { id, label, raw: value };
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

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function errorDetails(data, text) {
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
