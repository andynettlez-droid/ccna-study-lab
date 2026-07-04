# CML API Smoke Helper

Read-only smoke check for the local CML-Free appliance.

The helper uses Node.js built-ins only. It never stores credentials and only reads `CML_USERNAME` and `CML_PASSWORD` from the current shell environment.

## Run

Unauthenticated status check:

```powershell
node .\06-tools\cml\cml-smoke.mjs --status
```

Authenticated inventory check:

```powershell
$env:CML_USERNAME="admin"
$env:CML_PASSWORD="<password>"
node .\06-tools\cml\cml-smoke.mjs --inventory
```

By default, `CML_BASE_URL` is `https://192.168.133.132`. To override it for a certificate-valid CML endpoint:

```powershell
$env:CML_BASE_URL="https://cml.example.local"
node .\06-tools\cml\cml-smoke.mjs --all
```

## Safety

- Allowed endpoints are limited to:
  - `GET /api/v0/system_information`
  - `POST /api/v0/authenticate`
  - `GET /api/v0/node_definitions`
  - `GET /api/v0/labs`
- The local self-signed certificate bypass is limited to `https://192.168.133.132`.
- Create, start, stop, and delete commands are refused.

## API Route Discovery

CML-Free exposes local Swagger docs:

- `https://192.168.133.132/api/v0/ui`
- `https://192.168.133.132/api/v0/openapi.json`

Read-only helper:

```powershell
node .\06-tools\cml\discover-cml-ui-api.mjs
```

Focused route notes for Phase 1 are in `openapi-route-summary.md`.

## One-Node Boot Proof

Plan only:

```powershell
node .\06-tools\cml\cml-one-node-proof.mjs --plan
```

Preflight with credentials in the current shell:

```powershell
$env:CML_USERNAME = "<cml-user>"
$env:CML_PASSWORD = "<cml-password>"
node .\06-tools\cml\cml-one-node-proof.mjs --preflight
```

Execute the one-node proof only when ready:

```powershell
$env:CML_USERNAME = "<cml-user>"
$env:CML_PASSWORD = "<cml-password>"
$env:CCNA_CML_ALLOW_MUTATION = "YES_CREATE_ONE_NODE_PROOF"
node .\06-tools\cml\cml-one-node-proof.mjs --execute
```

The proof helper creates one lab, adds one `IOL-L2` node by default, starts it, and writes evidence under `00-dashboard/`. It only stops the proof node when `--stop` is used with its explicit guard flag. It never wipes or deletes labs.

Refresh evidence from the existing proof lab without creating anything:

```powershell
$env:CML_USERNAME = "<cml-user>"
$env:CML_PASSWORD = "<cml-password>"
node .\06-tools\cml\cml-one-node-proof.mjs --collect
```

The collect mode finds `ccna-phase-0-iol-l2-proof`, reads the first proof node state and console log, then writes a new evidence file under `00-dashboard/`.

Stop the proof node after evidence review:

```powershell
$env:CML_USERNAME = "<cml-user>"
$env:CML_PASSWORD = "<cml-password>"
$env:CCNA_CML_ALLOW_MUTATION = "YES_STOP_ONE_NODE_PROOF"
node .\06-tools\cml\cml-one-node-proof.mjs --stop
```

The stop mode only targets the proof node in `ccna-phase-0-iol-l2-proof`. It does not wipe or delete the lab.

## Safety Tests

```powershell
node --test .\06-tools\cml\cml-safety.test.mjs
```

These tests verify that mutation-style commands remain locked without credentials and explicit proof-run approval.
