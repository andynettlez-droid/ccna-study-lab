import { Client } from "ssh2";

const DEFAULT_CONSOLE_PORT = 22;
const DEFAULT_READY_TIMEOUT_MS = 10000;
const DEFAULT_COMMAND_TIMEOUT_MS = 45000;
const COMMAND_DELAY_MS = 1800;
const PING_DELAY_MS = 7000;

export async function collectConsoleState(config, manifest, entry, options = {}) {
  const host = options.consoleHost || config.baseUrl.hostname;
  const port = Number.parseInt(options.consolePort || process.env.CML_CONSOLE_PORT || DEFAULT_CONSOLE_PORT, 10);
  const nodes = manifest.nodes || [];
  const results = [];

  for (const node of nodes) {
    const registered = entry.nodes?.[node.id];
    const commands = node.read_commands || defaultReadCommands(node);
    if (!registered?.id || commands.length === 0) continue;
    results.push(
      await runConsoleCommands({
        host,
        port,
        username: config.username,
        password: config.password,
        labName: entry.name,
        nodeLabel: registered.label || node.label || node.id,
        commands,
        timeoutMs: options.commandTimeoutMs || DEFAULT_COMMAND_TIMEOUT_MS,
      })
    );
  }

  return results;
}

export function defaultReadCommands(node) {
  const definition = String(node?.node_definition || "").toLowerCase();
  if (definition.includes("l2") || definition.includes("switch")) {
    return ["show vlan brief", "show interfaces status"];
  }
  if (definition.includes("iol") || definition.includes("router")) {
    return ["show ip interface brief"];
  }
  return [];
}

export async function runConsoleCommands(options) {
  const {
    host,
    port = DEFAULT_CONSOLE_PORT,
    username,
    password,
    labName,
    nodeLabel,
    commands,
    timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  } = options;

  if (!host || !username || !password) {
    throw userError("CML console collection requires host, username, and password.");
  }
  if (!labName || !nodeLabel) {
    throw userError("CML console collection requires a lab name and node label.");
  }

  const raw = await sshConsoleSession({
    host,
    port,
    username,
    password,
    openPath: consoleOpenPath(labName, nodeLabel),
    commands,
    timeoutMs,
  });

  const commandOutputs = splitCommandOutputs(raw, commands);
  return {
    node: nodeLabel,
    open_path: consoleOpenPath(labName, nodeLabel),
    raw,
    commands: commandOutputs.map((item) => ({
      ...item,
      parsed: parseCommandOutput(item.command, item.output),
    })),
  };
}

export function parseCommandOutput(command, output) {
  const normalized = command.trim().toLowerCase();
  if (normalized === "show ip interface brief") return { interfaces: parseShowIpInterfaceBrief(output) };
  if (normalized === "show vlan brief") return { vlans: parseShowVlanBrief(output) };
  if (normalized === "show interfaces status") return { interfaces: parseShowInterfacesStatus(output) };
  if (normalized.startsWith("ping ")) return { ping: parsePing(output) };
  return {};
}

export function parseShowIpInterfaceBrief(output) {
  const rows = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Interface ") || trimmed.startsWith("----")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 6 || !/^(?:[A-Za-z]+|Vlan|Loopback|Gigabit|Ethernet|Fast)/.test(parts[0])) continue;
    rows.push({
      interface: parts[0],
      ip_address: parts[1],
      ok: parts[2],
      method: parts[3],
      status: parts.slice(4, -1).join(" "),
      protocol: parts.at(-1),
    });
  }
  return rows;
}

export function parseShowVlanBrief(output) {
  const rows = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (!match) continue;
    rows.push({
      vlan: Number.parseInt(match[1], 10),
      name: match[2],
      status: match[3],
      ports: match[4] ? match[4].split(/\s*,\s*/).filter(Boolean) : [],
    });
  }
  return rows;
}

export function parseShowInterfacesStatus(output) {
  const rows = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Port ") || trimmed.startsWith("----")) continue;
    const parts = trimmed.split(/\s+/);
    if (!/^Et|^Gi|^Fa|^Te|^Twe|^Hu/i.test(parts[0] || "") || parts.length < 6) continue;
    rows.push({
      port: parts[0],
      status: parts.at(-5),
      vlan: parts.at(-4),
      duplex: parts.at(-3),
      speed: parts.at(-2),
      type: parts.at(-1),
      name: parts.slice(1, -5).join(" "),
    });
  }
  return rows;
}

export function parsePing(output) {
  const match = output.match(/Success rate is\s+(\d+)\s+percent\s+\((\d+)\/(\d+)\)/i);
  if (!match) return { success_rate: null, received: null, sent: null };
  return {
    success_rate: Number.parseInt(match[1], 10),
    received: Number.parseInt(match[2], 10),
    sent: Number.parseInt(match[3], 10),
  };
}

function sshConsoleSession(options) {
  const { host, port, username, password, openPath, commands, timeoutMs } = options;
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let raw = "";
    let settled = false;

    const timer = setTimeout(() => {
      finish(new Error(`CML console command collection timed out for ${openPath}`));
    }, timeoutMs);

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.end();
      if (error) reject(error);
      else resolve(cleanTerminal(raw));
    }

    conn
      .on("ready", () => {
        conn.exec(`open ${openPath}`, { pty: { term: "vt100", cols: 140, rows: 50 } }, async (error, stream) => {
          if (error) {
            finish(error);
            return;
          }
          stream.on("data", (chunk) => {
            raw += chunk.toString("utf8");
          });
          stream.stderr.on("data", (chunk) => {
            raw += chunk.toString("utf8");
          });
          stream.on("error", finish);

          try {
            await delay(2500);
            stream.write("\r");
            await delay(500);
            stream.write("terminal length 0\r");
            await delay(800);
            for (const command of commands) {
              stream.write(`${command}\r`);
              await delay(commandDelay(command));
            }
            stream.write("\x1d");
            await delay(500);
            stream.close();
            finish();
          } catch (error) {
            finish(error);
          }
        });
      })
      .on("error", finish)
      .connect({
        host,
        port,
        username,
        password,
        readyTimeout: DEFAULT_READY_TIMEOUT_MS,
        keepaliveInterval: 5000,
      });
  });
}

function splitCommandOutputs(raw, commands) {
  return commands.map((command, index) => {
    const start = raw.indexOf(command);
    const nextCommand = commands.slice(index + 1).find((candidate) => raw.indexOf(candidate, start + command.length) !== -1);
    const end = nextCommand ? raw.indexOf(nextCommand, start + command.length) : raw.length;
    const output = start === -1 ? "" : raw.slice(start + command.length, end);
    return {
      command,
      output: trimPromptNoise(output),
    };
  });
}

function trimPromptNoise(output) {
  return output
    .split(/\r?\n/)
    .filter((line) => !/^disconnected\.$/i.test(line.trim()))
    .join("\n")
    .replace(/\n?[A-Za-z][A-Za-z0-9_.-]*[>#]\s*$/s, "")
    .trim();
}

function cleanTerminal(value) {
  return String(value || "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\r/g, "");
}

function commandDelay(command) {
  return command.trim().toLowerCase().startsWith("ping ") ? PING_DELAY_MS : COMMAND_DELAY_MS;
}

function consoleOpenPath(labName, nodeLabel) {
  return `/${safeConsolePathPart(labName)}/${safeConsolePathPart(nodeLabel)}/0`;
}

function safeConsolePathPart(value) {
  const text = String(value || "").trim();
  if (!text || text.includes("/") || /[\r\n]/.test(text)) {
    throw userError(`Unsafe CML console path part: ${text || "(empty)"}`);
  }
  return text;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function userError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}
