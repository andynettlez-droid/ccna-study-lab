# CCNA Study Lab

CCNA study tooling for turning lab practice into repeatable, checkable work.
This public snapshot focuses on the safe automation pieces: CML-Free helpers,
lab manifests, local lifecycle guards, and parser/grading tests.

The private learning workspace also contains screenshots, downloaded lab
artifacts, lesson notes, and personal progress journals. Those are intentionally
excluded here.

## What This Demonstrates

- `labctl`, a thin Node.js CLI for planning, reading, grading, and safely
  managing local CML lab lifecycles.
- CML safety checks that refuse mutation unless explicit guard environment
  variables are set.
- Deterministic manifest rendering for a three-node CML-Free smoke lab.
- IOS parser tests for interface, VLAN, and ping output.
- Local registry logic that tracks lab ownership without storing credentials.

## Run Checks

```bash
npm install
npm test
```

The tests are designed to run without CML credentials. They verify plan/dry-run
behavior, parser output, grading logic, and mutation safety gates.

## CML Usage

Read-only and planning commands do not require credentials:

```bash
node lib/labctl/labctl.mjs plan smoke
node lib/labctl/labctl.mjs up smoke --dry-run
node lib/labctl/labctl.mjs status smoke
```

Live CML lifecycle commands require credentials from the shell environment and
an explicit mutation guard. Credentials are not stored in this repo.

## Public Snapshot Boundaries

Excluded from this repository:

- downloaded Cisco/CML images and archives;
- Packet Tracer or paid-course files;
- raw screenshots and VM setup captures;
- personal progress dashboards;
- generated narration/audio assets.
