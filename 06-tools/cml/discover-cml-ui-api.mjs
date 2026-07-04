#!/usr/bin/env node

import http from "node:http";
import https from "node:https";
import process from "node:process";

const DEFAULT_BASE_URL = "https://192.168.133.132";
const LOCAL_CML_HOST = "192.168.133.132";
const REQUEST_TIMEOUT_MS = 15000;
const MAX_ASSETS = 80;

main().catch((error) => {
  console.error(`CML UI API discovery failed: ${sanitizeError(error)}`);
  process.exitCode = error.exitCode || 1;
});

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const baseUrl = parseBaseUrl(process.env.CML_BASE_URL || DEFAULT_BASE_URL);
  if (!isAllowedBase(baseUrl)) {
    throw userError("This read-only helper only targets the configured local CML base URL.");
  }

  console.log(`CML base URL: ${formatBaseUrl(baseUrl)}`);
  console.log("Mode: read-only UI asset scan; no credentials, no API mutation");

  const html = await fetchText(baseUrl, "/");
  const assets = findAssets(html).slice(0, MAX_ASSETS);
  console.log(`UI assets discovered: ${assets.length}`);

  const endpointMap = new Map();
  for (const asset of assets) {
    if (!asset.endsWith(".js")) continue;
    const text = await fetchText(baseUrl, asset);
    for (const endpoint of findApiEndpoints(text)) {
      if (!endpointMap.has(endpoint)) endpointMap.set(endpoint, new Set());
      endpointMap.get(endpoint).add(asset);
    }
  }

  const endpoints = [...endpointMap.keys()].sort();
  console.log(`API-like endpoint strings discovered: ${endpoints.length}`);
  for (const endpoint of endpoints) {
    const sources = [...endpointMap.get(endpoint)].slice(0, 3).join(", ");
    console.log(`${endpoint}    [${sources}]`);
  }

  if (endpoints.includes("/api/v0/ui")) {
    const routes = await fetchOpenApiRoutes(baseUrl);
    const relevantRoutes = routes.filter(isPhaseRelevantRoute);
    console.log(`OpenAPI routes discovered: ${routes.length}`);
    console.log(`Phase-relevant routes: ${relevantRoutes.length}`);
    for (const route of relevantRoutes) {
      console.log(`${route.method} ${route.path} :: ${route.summary || route.operationId}`);
    }
  }
}

function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") args.help = true;
    else throw userError(`Unknown option: ${arg}`);
  }
  return args;
}

function findAssets(html) {
  const assets = [];
  const assetPattern = /(?:src|href)=["']([^"']+)["']/g;
  for (const match of html.matchAll(assetPattern)) {
    const value = match[1];
    if (!/\.(js|css)(?:[?#].*)?$/i.test(value)) continue;
    assets.push(value);
  }
  return [...new Set(assets)].sort();
}

function findApiEndpoints(text) {
  const endpoints = new Set();
  const patterns = [
    /["'`]((?:\/api\/v\d+\/)[^"'`\s?#]+)["'`]/g,
    /["'`]((?:api\/v\d+\/)[^"'`\s?#]+)["'`]/g,
  ];

  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const endpoint = match[1].startsWith("/") ? match[1] : `/${match[1]}`;
      if (!endpoint.includes("${") && !endpoint.includes("+")) endpoints.add(endpoint);
    }
  }
  return [...endpoints];
}

async function fetchText(baseUrl, pathName) {
  const url = new URL(pathName, baseUrl);
  if (!sameOrigin(baseUrl, url)) throw userError(`Refusing cross-origin asset: ${url.href}`);

  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: "GET",
        timeout: REQUEST_TIMEOUT_MS,
        headers: { Accept: "text/html,application/javascript,text/javascript,*/*" },
        ...(isLocalSelfSignedCml(baseUrl) ? { rejectUnauthorized: false } : {}),
      },
      (response) => {
        if ((response.statusCode || 0) >= 300 && (response.statusCode || 0) < 400 && response.headers.location) {
          reject(new Error(`Unexpected redirect from ${url.pathname} to ${response.headers.location}`));
          return;
        }

        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const status = response.statusCode || 0;
          const text = Buffer.concat(chunks).toString("utf8");
          if (status >= 200 && status < 300) {
            resolve(text);
            return;
          }
          reject(new Error(`GET ${url.pathname} returned HTTP ${status}`));
        });
      }
    );

    request.on("timeout", () => request.destroy(new Error(`GET ${url.pathname} timed out`)));
    request.on("error", reject);
    request.end();
  });
}

async function fetchOpenApiRoutes(baseUrl) {
  const text = await fetchText(baseUrl, "/api/v0/openapi.json");
  const api = JSON.parse(text);
  const routes = [];
  for (const [pathName, methods] of Object.entries(api.paths || {})) {
    for (const [method, operation] of Object.entries(methods || {})) {
      routes.push({
        method: method.toUpperCase(),
        path: pathName,
        summary: operation.summary || "",
        operationId: operation.operationId || "",
      });
    }
  }
  return routes.sort((a, b) => `${a.path}${a.method}`.localeCompare(`${b.path}${b.method}`));
}

function isPhaseRelevantRoute(route) {
  if (["/authenticate", "/authentication", "/system_information", "/node_definitions", "/image_definitions", "/labs"].includes(route.path)) {
    return true;
  }
  return (
    route.path.startsWith("/labs/{lab_id}") &&
    !route.path.includes("/annotations") &&
    !route.path.includes("/associations") &&
    !route.path.includes("/capture") &&
    !route.path.includes("/condition") &&
    !route.path.includes("/groups") &&
    !route.path.includes("/smart_annotations") &&
    !route.path.includes("/tile")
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

function isAllowedBase(baseUrl) {
  return baseUrl.hostname === LOCAL_CML_HOST || Boolean(process.env.CML_BASE_URL);
}

function sameOrigin(baseUrl, url) {
  return baseUrl.protocol === url.protocol && baseUrl.host === url.host;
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

function printHelp() {
  console.log(`
Read-only CML UI API endpoint discovery.

Usage:
  node 06-tools/cml/discover-cml-ui-api.mjs

Environment:
  CML_BASE_URL    Defaults to ${DEFAULT_BASE_URL}

This helper fetches only same-origin CML UI assets and prints API-like endpoint strings.
It does not authenticate and does not mutate labs.
`);
}
