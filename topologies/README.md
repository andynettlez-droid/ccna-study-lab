# Topologies

This folder is for netlab-powered labs.

Each lab should follow this shape:

```text
topologies/<lab-id>/
  topology.yml
  lesson.md
  solution/
  checks/
```

Rules:

- Keep pilot labs at 5 nodes or fewer.
- Prefer outcome checks over config-text checks.
- Use CML-Free for Cisco CLI fidelity.
- Use FRR or SR Linux when a free container image is enough.
- Do not mark a lab complete until `netlab up`, `netlab validate`, pytest checks, and `netlab down` have all passed.
