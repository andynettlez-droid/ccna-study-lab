import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import {
  defaultReadCommands,
  parsePing,
  parseShowInterfacesStatus,
  parseShowIpInterfaceBrief,
  parseShowVlanBrief,
} from "./cml-console.mjs";
import { gradeReadResult } from "./cml-grade.mjs";
import { LABCTL_WIPE_FLAG, normalizeInterfaces, selectNextInterface } from "./cml-lifecycle.mjs";
import { renderLifecyclePlan } from "./cml-renderer.mjs";
import { loadLabManifest } from "./lab-manifest.mjs";
import { getRegisteredLab, readRegistry, registerLab, unregisterLab } from "./registry.mjs";

const NODE = process.execPath;
const TEST_REGISTRY_ROOT = mkdtempSync(path.join(tmpdir(), "labctl-cli-registry-"));

test("smoke manifest loads and stays under CML-Free cap", () => {
  const { manifest } = loadLabManifest("smoke");
  assert.equal(manifest.id, "smoke");
  assert.equal(manifest.provider, "cml-free");
  assert.equal(manifest.nodes.length, 3);
  assert.equal(manifest.limits.maxCountedNodes, 5);
  assert.deepEqual(
    manifest.nodes.map((node) => node.node_definition),
    ["iol", "iol-l2", "iol"]
  );
});

test("registry round trip is local and owner-scoped", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), "labctl-registry-"));
  try {
    assert.deepEqual(readRegistry({ rootDir }).labs, []);
    registerLab(
      {
        id: "smoke",
        name: "ccna-smoke",
        lab_id: "90f84e38-a71c-4d57-8d90-00fa8a197385",
      },
      { rootDir }
    );
    const registered = getRegisteredLab("ccna-smoke", { rootDir });
    assert.equal(registered.lab_id, "90f84e38-a71c-4d57-8d90-00fa8a197385");
    assert.equal(unregisterLab("ccna-smoke", { rootDir }), 1);
    assert.equal(getRegisteredLab("ccna-smoke", { rootDir }), null);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test("labctl plan and dry-run lifecycle do not require CML credentials", () => {
  const plan = runLabctl(["plan", "smoke"]);
  assert.equal(plan.status, 0);
  assert.match(plan.stdout, /Nodes: 3\/5/);
  assert.match(plan.stdout, /Registry: not registered/);

  const dryRun = runLabctl(["up", "smoke", "--dry-run"]);
  assert.equal(dryRun.status, 0);
  assert.match(dryRun.stdout, /No CML API mutation was performed/);
});

test("labctl status smoke reports local unregistered state without credentials", () => {
  const result = runLabctl(["status", "smoke"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /not registered/);
  assert.match(result.stdout, /Planned nodes: 3/);
});

test("CML renderer produces deterministic lab and node payloads", () => {
  const { manifest } = loadLabManifest("smoke");
  const plan = renderLifecyclePlan(manifest);
  assert.equal(plan.lab.title, "ccna-smoke");
  assert.match(plan.lab.notes, /owner=ccna-study-labctl/);
  assert.deepEqual(
    plan.nodes.map((node) => [node.local_id, node.payload.node_definition, node.payload.label]),
    [
      ["r1", "iol", "r1"],
      ["sw1", "iol-l2", "sw1"],
      ["r2", "iol", "r2"],
    ]
  );
  assert.match(plan.nodes[0].payload.configuration, /hostname r1/);
  assert.match(plan.nodes[1].payload.configuration, /vlan 10/);
  assert.match(plan.nodes[2].payload.configuration, /ip address 10\.0\.10\.2/);
  assert.equal(plan.links[0].status, "pending-interface-map");
});

test("console parsers extract useful IOS state", () => {
  assert.deepEqual(parseShowIpInterfaceBrief(`
Interface              IP-Address      OK? Method Status                Protocol
Ethernet0/0            10.0.10.1       YES TFTP   up                    up
Ethernet0/1            unassigned      YES unset  administratively down down
`), [
    { interface: "Ethernet0/0", ip_address: "10.0.10.1", ok: "YES", method: "TFTP", status: "up", protocol: "up" },
    { interface: "Ethernet0/1", ip_address: "unassigned", ok: "YES", method: "unset", status: "administratively down", protocol: "down" },
  ]);

  assert.deepEqual(parseShowVlanBrief(`
10   VLAN0010                         active    Et0/0, Et0/1
`), [
    { vlan: 10, name: "VLAN0010", status: "active", ports: ["Et0/0", "Et0/1"] },
  ]);

  assert.deepEqual(parseShowInterfacesStatus(`
Et0/0        to r1              connected    10           full   auto 10/100/1000BaseTX
Et0/2                           connected    1            full   auto 10/100/1000BaseTX
`), [
    { port: "Et0/0", status: "connected", vlan: "10", duplex: "full", speed: "auto", type: "10/100/1000BaseTX", name: "to r1" },
    { port: "Et0/2", status: "connected", vlan: "1", duplex: "full", speed: "auto", type: "10/100/1000BaseTX", name: "" },
  ]);

  assert.deepEqual(parsePing("Success rate is 80 percent (4/5), round-trip min/avg/max = 4/5/6 ms"), {
    success_rate: 80,
    received: 4,
    sent: 5,
  });
});

test("default console read commands follow device role", () => {
  assert.deepEqual(defaultReadCommands({ node_definition: "iol" }), ["show ip interface brief"]);
  assert.deepEqual(defaultReadCommands({ node_definition: "iol-l2" }), ["show vlan brief", "show interfaces status"]);
});

test("smoke grader evaluates parsed live state", () => {
  const { manifest } = loadLabManifest("smoke");
  const result = gradeReadResult(makeSmokeReadResult(), manifest);
  assert.equal(result.passed, true);
  assert.equal(result.checks.length, 7);

  const brokenRead = makeSmokeReadResult();
  brokenRead.devices[0].commands[1].parsed.ping.success_rate = 0;
  const broken = gradeReadResult(brokenRead, manifest);
  assert.equal(broken.passed, false);
  assert.match(broken.checks.find((check) => check.id === "ping:r1:10.0.10.2").message, /expected ping success/);
});

test("labctl plan --json prints lifecycle payload plan", () => {
  const result = runLabctl(["plan", "smoke", "--json"]);
  assert.equal(result.status, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.lab.title, "ccna-smoke");
  assert.equal(plan.nodes.length, 3);
  assert.equal(plan.links.length, 2);
});

test("labctl up requires explicit mutation guard", () => {
  const result = runLabctl(["up", "smoke"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /CCNA_LABCTL_ALLOW_MUTATION=YES_LABCTL_CML/);
});

test("interface selection prefers unused physical ports by slot", () => {
  const interfaces = normalizeInterfaces([
    { id: "loopback", label: "Loopback0", type: "loopback", slot: 0 },
    { id: "eth1", label: "Ethernet0/1", type: "physical", slot: 1 },
    { id: "eth0", label: "Ethernet0/0", type: "physical", slot: 0 },
    { id: "eth2", label: "Ethernet0/2", type: "physical", slot: 2, is_connected: true },
  ]);
  const used = new Set();
  assert.equal(selectNextInterface({ label: "sw1", interfaces }, used).id, "eth0");
  assert.equal(selectNextInterface({ label: "sw1", interfaces }, used).id, "eth1");
});

test("wipe guard constant is explicit and separate from mutation guard", () => {
  assert.equal(LABCTL_WIPE_FLAG, "YES_WIPE_REGISTRY_LAB");
});

function runLabctl(args) {
  return spawnSync(NODE, ["lib/labctl/labctl.mjs", ...args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      CML_USERNAME: "",
      CML_PASSWORD: "",
      CCNA_CML_ALLOW_MUTATION: "",
      CCNA_LABCTL_ALLOW_MUTATION: "",
      LABCTL_REGISTRY_ROOT: TEST_REGISTRY_ROOT,
    },
    encoding: "utf8",
  });
}

function makeSmokeReadResult() {
  return {
    lab: { name: "ccna-smoke", lab_id: "test" },
    devices: [
      {
        id: "r1",
        label: "r1",
        commands: [
          {
            command: "show ip interface brief",
            parsed: { interfaces: [{ interface: "Ethernet0/0", ip_address: "10.0.10.1", status: "up", protocol: "up" }] },
          },
          { command: "ping 10.0.10.2", parsed: { ping: { success_rate: 100, received: 5, sent: 5 } } },
        ],
      },
      {
        id: "sw1",
        label: "sw1",
        commands: [
          { command: "show vlan brief", parsed: { vlans: [{ vlan: 10, status: "active", ports: ["Et0/0", "Et0/1"] }] } },
          {
            command: "show interfaces status",
            parsed: {
              interfaces: [
                { port: "Et0/0", status: "connected", vlan: "10" },
                { port: "Et0/1", status: "connected", vlan: "10" },
              ],
            },
          },
        ],
      },
      {
        id: "r2",
        label: "r2",
        commands: [
          {
            command: "show ip interface brief",
            parsed: { interfaces: [{ interface: "Ethernet0/0", ip_address: "10.0.10.2", status: "up", protocol: "up" }] },
          },
          { command: "ping 10.0.10.1", parsed: { ping: { success_rate: 100, received: 5, sent: 5 } } },
        ],
      },
    ],
  };
}
