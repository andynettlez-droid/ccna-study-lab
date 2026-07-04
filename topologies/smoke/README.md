# Smoke Lab

This lab is the Phase 1 CML-Free lifecycle smoke test after Phase 0.2 proved Cisco IOL-L2 boot.

Intended proof:

1. Bring up a tiny topology.
2. Confirm management reachability.
3. Read live device state.
4. Tear it down cleanly.

Control plane:

- CML API creates/starts/stops the Cisco nodes inside CML-Free.
- netlab `external` is evaluated for config and validation once node management details are stable.
- `labctl` wraps the lifecycle so the student-facing flow is one command, not a pile of CML clicks.

Local manifest:

- `cml-lab.json`

Safe read-only commands:

```powershell
node .\lib\labctl\labctl.mjs plan smoke
node .\lib\labctl\labctl.mjs up smoke --dry-run
node .\lib\labctl\labctl.mjs status smoke
```

Verified CML lifecycle commands:

```powershell
$env:CML_USERNAME = "<cml-user>"
$env:CML_PASSWORD = "<cml-password>"
$env:CCNA_LABCTL_ALLOW_MUTATION = "YES_LABCTL_CML"
node .\lib\labctl\labctl.mjs up smoke
node .\lib\labctl\labctl.mjs read smoke
node .\lib\labctl\labctl.mjs down smoke
```

If `up` needs to replace startup config on the existing registry-owned smoke lab, CML can require a wipe before accepting node config changes:

```powershell
$env:CCNA_LABCTL_ALLOW_WIPE = "YES_WIPE_REGISTRY_LAB"
```

Use that only for the project-owned `ccna-smoke` registry lab. It does not authorize touching manual labs.

Evidence:

- `00-dashboard/cml-smoke-lifecycle-2026-06-23.md`
- `00-dashboard/cml-smoke-base-config-2026-06-23.md`
- `00-dashboard/cml-smoke-live-read-2026-06-23.md`
- `00-dashboard/cml-smoke-grade-2026-06-23.md`

Do not run this lab until:

- Phase 0.1 exit criteria are green.
- Phase 0.2 records one Cisco IOL or IOL-L2 node booting inside CML-Free.
- The legal runtime remains CML-Free; do not extract Cisco images into containerlab.

Current gap before Phase 1.1 is fully green:

- Clean delete/recreate rebuild remains deliberately locked. Command-level reads are now working through the CML terminal server, including router interface state, switch VLAN state, and bidirectional pings.

Current grading status:

- `labctl grade smoke` passes 7/7 outcome checks against live IOS state.
