# CML OpenAPI Route Summary

Date captured: 2026-06-23

Source:

- Local CML-Free Swagger UI: `https://192.168.133.132/api/v0/ui`
- Local OpenAPI document: `https://192.168.133.132/api/v0/openapi.json`

Do not commit the full generated OpenAPI JSON unless needed. It is large and can be pulled from the local CML appliance.

## Read-Only Health And Inventory

| Method | Route | Use |
| --- | --- | --- |
| `GET` | `/api/v0/system_information` | Public readiness/version check. |
| `POST` | `/api/v0/authenticate` | Get API token from CML app credentials. |
| `GET` | `/api/v0/authentication` | Check current authenticated user. |
| `GET` | `/api/v0/node_definitions` | Verify `IOL` and `IOL-L2` definitions. |
| `GET` | `/api/v0/image_definitions` | Verify backing images if needed. |
| `GET` | `/api/v0/labs` | List visible labs. |

## Lab Lifecycle

| Method | Route | Use |
| --- | --- | --- |
| `POST` | `/api/v0/labs` | Create a new lab. |
| `GET` | `/api/v0/labs/{lab_id}` | Read lab details. |
| `PATCH` | `/api/v0/labs/{lab_id}` | Update lab details. |
| `DELETE` | `/api/v0/labs/{lab_id}` | Delete lab. Use only for registry-owned labs. |
| `PUT` | `/api/v0/labs/{lab_id}/start` | Start the full lab simulation. |
| `PUT` | `/api/v0/labs/{lab_id}/stop` | Stop the full lab simulation. |
| `PUT` | `/api/v0/labs/{lab_id}/wipe` | Wipe persisted state after stop. |
| `GET` | `/api/v0/labs/{lab_id}/state` | Read overall simulation state. |
| `GET` | `/api/v0/labs/{lab_id}/lab_element_state` | Read all node/interface/link states. |
| `GET` | `/api/v0/labs/{lab_id}/topology` | Read lab topology. |
| `GET` | `/api/v0/labs/{lab_id}/download` | Download CML YAML. |

## Nodes, Interfaces, Links

| Method | Route | Use |
| --- | --- | --- |
| `POST` | `/api/v0/labs/{lab_id}/nodes` | Add one or more nodes. |
| `GET` | `/api/v0/labs/{lab_id}/nodes` | List node IDs. |
| `GET` | `/api/v0/labs/{lab_id}/nodes/{node_id}` | Read node details. |
| `PATCH` | `/api/v0/labs/{lab_id}/nodes/{node_id}` | Update node details. |
| `DELETE` | `/api/v0/labs/{lab_id}/nodes/{node_id}` | Delete a node. |
| `PUT` | `/api/v0/labs/{lab_id}/nodes/{node_id}/state/start` | Start one node. |
| `PUT` | `/api/v0/labs/{lab_id}/nodes/{node_id}/state/stop` | Stop one node. |
| `GET` | `/api/v0/labs/{lab_id}/nodes/{node_id}/state` | Read one node state. |
| `GET` | `/api/v0/labs/{lab_id}/nodes/{node_id}/interfaces` | Read node interfaces. |
| `POST` | `/api/v0/labs/{lab_id}/interfaces` | Create interfaces. |
| `POST` | `/api/v0/labs/{lab_id}/links` | Create links between interfaces. |
| `GET` | `/api/v0/labs/{lab_id}/links` | List links. |

## Console And Verification

| Method | Route | Use |
| --- | --- | --- |
| `GET` | `/api/v0/labs/{lab_id}/nodes/{node_id}/consoles/{console_id}/log` | Read console log for boot proof. |
| `GET` | `/api/v0/labs/{lab_id}/nodes/{node_id}/keys/console` | Get console access key. |
| `GET` | `/api/v0/keys/console` | Get all console keys. |
| `GET` | `/api/v0/labs/{lab_id}/layer3_addresses` | Read discovered node L3 addresses. |
| `GET` | `/api/v0/labs/{lab_id}/nodes/{node_id}/layer3_addresses` | Read one node's discovered L3 addresses. |
| `GET` | `/api/v0/labs/{lab_id}/pyats_testbed` | Generate pyATS testbed YAML for verification. |

## Phase 1 Implication

`labctl up smoke` should use CML API lifecycle routes, but only after the Phase 0.2 single-node boot proof is recorded. The implementation must keep a local ownership registry and only stop/wipe/delete labs that registry created.
