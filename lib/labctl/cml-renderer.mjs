const PROJECT_OWNER = "ccna-study-labctl";

export function renderCmlLabPayload(manifest) {
  return {
    title: manifest.title,
    description: manifest.description || `CCNA lab ${manifest.id}`,
    notes: [
      `owner=${PROJECT_OWNER}`,
      `lab=${manifest.id}`,
      `schema=${manifest.schema}`,
      `provider=${manifest.provider}`,
    ].join("; "),
  };
}

export function renderCmlNodePayloads(manifest) {
  return manifest.nodes.map((node) => ({
    local_id: node.id,
    payload: {
      label: node.label,
      x: node.x,
      y: node.y,
      node_definition: node.node_definition,
      tags: [`ccna:${manifest.id}`, `ccna-role:${node.role || "node"}`],
      ...(node.configuration ? { configuration: node.configuration } : {}),
    },
  }));
}

export function renderLifecyclePlan(manifest) {
  return {
    lab: renderCmlLabPayload(manifest),
    nodes: renderCmlNodePayloads(manifest),
    links: manifest.links.map((link) => ({
      local_id: link.id,
      endpoints: [link.a, link.b],
      status: "pending-interface-map",
    })),
    warnings: [
      "Link creation requires CML-created interface IDs; map interfaces after nodes are created with populate_interfaces=true.",
      "Do not stop, wipe, or delete labs not present in .labctl/cml-labs.json.",
    ],
  };
}
