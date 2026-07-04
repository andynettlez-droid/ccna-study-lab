# CML Lifecycle Contract

Status: Phase 1 CML lifecycle, live device-read proof, and first smoke grade captured.

## Authority Split

- CML API owns Cisco lab lifecycle inside CML-Free.
- netlab remains the topology/config/validation model where it fits.
- `labctl` is the user-facing wrapper.

Route reference: `06-tools/cml/openapi-route-summary.md`.

## Safety Rules

`labctl` may only mutate CML labs that it created itself.

Project-created labs must use:

- Name prefix: `ccna-`
- Metadata/annotation when the API supports it: `owner=ccna-study-labctl`
- Local registry file: `.labctl/cml-labs.json`

The registry must contain:

```json
{
  "lab_id": "cml-lab-uuid",
  "name": "ccna-smoke",
  "created_by": "ccna-study-labctl",
  "created_at": "2026-06-23T00:00:00Z"
}
```

Do not stop, wipe, delete, or overwrite labs missing from that registry without explicit user confirmation at action time.

## Phase 1 Smoke Shape

Target topology after Phase 0.2 boot proof:

- `r1`: Cisco IOL router
- `r2`: Cisco IOL router
- `sw1`: Cisco IOL-L2 switch

Keep the lab to three counted nodes, under the CML-Free 5-node cap.

## Required Proofs

Before marking Phase 1.1 green:

1. [x] `labctl up smoke` creates/starts only the project smoke lab.
2. [x] Nodes reach console connectivity and boot state.
3. [x] Base startup config is rendered, synced, and applied at boot.
4. [x] `labctl read smoke` collects live CML API state.
5. [x] `labctl down smoke` stops only the project smoke lab.
6. [ ] The lab can be rebuilt reproducibly from a clean CML lab state.

Evidence:

- `00-dashboard/cml-smoke-lifecycle-2026-06-23.md`
- `00-dashboard/cml-smoke-base-config-2026-06-23.md`
- `00-dashboard/cml-smoke-live-read-2026-06-23.md`
- `00-dashboard/cml-smoke-grade-2026-06-23.md`

## Current Guard

Mutating commands require:

```text
CCNA_LABCTL_ALLOW_MUTATION=YES_LABCTL_CML
```

When changing startup config on an existing registry-owned CML lab, CML may reject node config edits while the lab is stopped. In that case, `labctl up` refuses to continue unless this extra guard is also set:

```text
CCNA_LABCTL_ALLOW_WIPE=YES_WIPE_REGISTRY_LAB
```

This wipe guard only applies to labs already present in `.labctl/cml-labs.json` with the `ccna-` ownership convention. `down` is still stop-only. Delete remains intentionally absent until the rebuild policy is reviewed.

## Phase 1.2 Live Read

`labctl read smoke` now summarizes live node state, image definitions, connected interfaces, links, Layer 3 discovery data, console tails, and parsed IOS command output collected through the CML terminal server.

The live-read proof returned:

- `r1` Ethernet0/0 `10.0.10.1` up/up.
- `r2` Ethernet0/0 `10.0.10.2` up/up.
- `sw1` VLAN 10 active on Et0/0 and Et0/1.
- Bidirectional router pings at 100 percent success.

## Current Gap

The remaining Phase 1.1 reproducibility gap is clean rebuild from an absent CML lab state. The current registry-owned smoke lab can be stopped, wiped for config replacement, started, read, and stopped. Delete/recreate is still intentionally absent until the rebuild policy is reviewed.

## Phase 2.1 First Grade

`labctl grade smoke` now evaluates the smoke manifest's `validate` rules using parsed command output from `labctl read smoke`.

Live proof:

- Grade: PASS.
- Checks: 7/7.
- Source: router interface state, switch VLAN/interface state, and bidirectional pings.
