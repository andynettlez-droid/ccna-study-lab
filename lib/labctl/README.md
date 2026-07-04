# labctl

`labctl` will become the stable command surface for agents and students.

Current safe commands:

```text
node lib/labctl/labctl.mjs cml-status
node lib/labctl/labctl.mjs cml-inventory
node lib/labctl/labctl.mjs gates
node lib/labctl/labctl.mjs plan smoke
node lib/labctl/labctl.mjs up smoke --dry-run
node lib/labctl/labctl.mjs status smoke
```

Verified CML lifecycle commands:

```text
labctl up <lab>
labctl down <lab>
labctl status <lab>
labctl read <lab>
labctl grade <lab>
```

`read` combines CML API state with read-only IOS command collection through the CML terminal server. Credentials are read from the current shell environment and are not stored.

`grade` uses the same read-only state and evaluates the lab manifest's `validate` rules. It does not configure, start, stop, wipe, or delete labs.

Mutating lifecycle commands require:

```powershell
$env:CML_USERNAME = "<cml-user>"
$env:CML_PASSWORD = "<cml-password>"
$env:CCNA_LABCTL_ALLOW_MUTATION = "YES_LABCTL_CML"
```

Startup-config rebuilds on an existing registry-owned lab may also require:

```powershell
$env:CCNA_LABCTL_ALLOW_WIPE = "YES_WIPE_REGISTRY_LAB"
```

Planned Phase 2 commands:

```text
labctl solve <lab>
```

Current gate: CML lifecycle commands work for the smoke manifest. Startup config sync is supported for registry-owned CML labs; when CML requires a wipe before replacing node configuration, `labctl` asks for the separate wipe guard above. `down` is stop-only; delete remains intentionally absent until ownership and rebuild policy are reviewed.

`plan` and `--dry-run` commands never require CML credentials because they only read local manifests and registry state.

## CML Status

No credentials required:

```powershell
node .\lib\labctl\labctl.mjs cml-status
```

Verified output on 2026-06-23:

```text
CML: https://192.168.133.132
Reachable: yes
Ready: true
Version: 2.10.0+build.13
```

## CML Inventory

Credentials stay in the current shell environment only:

```powershell
$env:CML_USERNAME = "<cml-user>"
$env:CML_PASSWORD = "<cml-password>"
node .\lib\labctl\labctl.mjs cml-inventory
```

Do not commit credentials or write them into repo files.

## Smoke Manifest

```powershell
node .\lib\labctl\labctl.mjs plan smoke
node .\lib\labctl\labctl.mjs plan smoke --json
node .\lib\labctl\labctl.mjs up smoke --dry-run
node .\lib\labctl\labctl.mjs status smoke
```

The smoke manifest lives at `topologies/smoke/cml-lab.json` and defines:

- `r1`: Cisco IOL router
- `sw1`: Cisco IOL-L2 switch
- `r2`: Cisco IOL router

It stays at 3 counted nodes, under the CML-Free 5-node cap.

`plan smoke --json` renders the deterministic CML lab and node payload plan. It still performs no CML API calls.

Verified on 2026-06-23:

- `labctl up smoke` created and started `ccna-smoke`.
- CML started three nodes: `r1` IOL, `sw1` IOL-L2, and `r2` IOL.
- `labctl read smoke --json` observed all nodes `BOOTED` and both links `STARTED`.
- Smoke startup config applied at boot: router console logs show config loaded from `unix:config`, and the switch console shows access VLAN 10 being created from startup config.
- `labctl read smoke --json` now summarizes devices, images, interface state, linked ports, Layer 3 discovery output, and console tails.
- `labctl read smoke --json` also collects IOS command output from the CML terminal server:
  - `r1` Ethernet0/0 is `10.0.10.1` up/up.
  - `r2` Ethernet0/0 is `10.0.10.2` up/up.
  - `sw1` has VLAN 10 active on Et0/0 and Et0/1.
- Router pings succeeded both directions at 100 percent.
- `labctl grade smoke` passed 7/7 outcome checks using the parsed command state.
- `labctl down smoke` stopped the registered lab without wiping or deleting it.

Evidence:

- `00-dashboard/cml-smoke-lifecycle-2026-06-23.md`
- `00-dashboard/cml-smoke-base-config-2026-06-23.md`
- `00-dashboard/cml-smoke-live-read-2026-06-23.md`
- `00-dashboard/cml-smoke-grade-2026-06-23.md`

Known gap: clean delete/recreate rebuild remains deliberately locked. The current rebuild path is stop plus guarded wipe for registry-owned labs only.

## Tests

```powershell
node --test .\lib\labctl\labctl.test.mjs
node --test .\06-tools\cml\cml-safety.test.mjs
```

## Implementation Rule

Keep this thin. It should wrap CML API lifecycle, netlab/external validation, pytest, and connection helpers without becoming its own lab engine.
