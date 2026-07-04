import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const NODE = process.execPath;
const CLEAN_ENV = {
  ...process.env,
  CML_USERNAME: "",
  CML_PASSWORD: "",
  CCNA_CML_ALLOW_MUTATION: "",
  NODE_TLS_REJECT_UNAUTHORIZED: "",
};

test("one-node proof plan is non-mutating and credential-free", () => {
  const result = runNode(["06-tools/cml/cml-one-node-proof.mjs", "--plan"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Mode: plan/);
  assert.match(result.stdout, /no mode deletes or wipes labs/);
});

test("one-node proof preflight refuses missing credentials", () => {
  const result = runNode(["06-tools/cml/cml-one-node-proof.mjs", "--preflight"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Set CML_USERNAME and CML_PASSWORD/);
});

test("read-only smoke helper refuses create-lab style command", () => {
  const result = runNode(["06-tools/cml/cml-smoke.mjs", "--create-lab"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing "--create-lab"/);
});

test("labctl lifecycle commands require explicit mutation guard", () => {
  const result = runNode(["lib/labctl/labctl.mjs", "up", "smoke"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing CML mutation/);
  assert.match(result.stderr, /CCNA_LABCTL_ALLOW_MUTATION=YES_LABCTL_CML/);
});

function runNode(args) {
  return spawnSync(NODE, args, {
    cwd: process.cwd(),
    env: CLEAN_ENV,
    encoding: "utf8",
  });
}
