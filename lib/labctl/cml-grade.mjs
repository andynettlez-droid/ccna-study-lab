export function gradeReadResult(readResult, manifest) {
  const rules = manifest.validate || {};
  const checks = [
    ...gradeInterfaces(readResult, rules.interfaces || []),
    ...gradeVlans(readResult, rules.vlans || []),
    ...gradeInterfaceStatus(readResult, rules.interface_status || []),
    ...gradePings(readResult, rules.pings || []),
  ];
  const passed = checks.length > 0 && checks.every((check) => check.pass);

  return {
    action: "grade",
    lab: readResult.lab,
    passed,
    summary: `${checks.filter((check) => check.pass).length}/${checks.length} checks passed`,
    checks,
  };
}

function gradeInterfaces(readResult, rules) {
  return rules.map((rule) => {
    const row = findParsedCommand(readResult, rule.node, "show ip interface brief")?.parsed?.interfaces
      ?.find((item) => item.interface === rule.interface);
    const failures = [];
    if (!row) failures.push(`Missing ${rule.node} ${rule.interface}`);
    else {
      if (rule.ip_address !== undefined && row.ip_address !== rule.ip_address) failures.push(`expected IP ${rule.ip_address}, got ${row.ip_address}`);
      if (rule.status !== undefined && row.status !== rule.status) failures.push(`expected status ${rule.status}, got ${row.status}`);
      if (rule.protocol !== undefined && row.protocol !== rule.protocol) failures.push(`expected protocol ${rule.protocol}, got ${row.protocol}`);
    }
    return outcome(`interface:${rule.node}:${rule.interface}`, failures);
  });
}

function gradeVlans(readResult, rules) {
  return rules.map((rule) => {
    const row = findParsedCommand(readResult, rule.node, "show vlan brief")?.parsed?.vlans
      ?.find((item) => item.vlan === rule.vlan);
    const failures = [];
    if (!row) failures.push(`Missing VLAN ${rule.vlan} on ${rule.node}`);
    else {
      if (rule.status !== undefined && row.status !== rule.status) failures.push(`expected status ${rule.status}, got ${row.status}`);
      for (const port of rule.ports || []) {
        if (!row.ports.includes(port)) failures.push(`expected port ${port} in VLAN ${rule.vlan}`);
      }
    }
    return outcome(`vlan:${rule.node}:${rule.vlan}`, failures);
  });
}

function gradeInterfaceStatus(readResult, rules) {
  return rules.map((rule) => {
    const row = findParsedCommand(readResult, rule.node, "show interfaces status")?.parsed?.interfaces
      ?.find((item) => item.port === rule.port);
    const failures = [];
    if (!row) failures.push(`Missing ${rule.node} ${rule.port}`);
    else {
      if (rule.status !== undefined && row.status !== rule.status) failures.push(`expected status ${rule.status}, got ${row.status}`);
      if (rule.vlan !== undefined && String(row.vlan) !== String(rule.vlan)) failures.push(`expected VLAN ${rule.vlan}, got ${row.vlan}`);
    }
    return outcome(`interface-status:${rule.node}:${rule.port}`, failures);
  });
}

function gradePings(readResult, rules) {
  return rules.map((rule) => {
    const command = findPingCommand(readResult, rule.node, rule.target);
    const ping = command?.parsed?.ping;
    const failures = [];
    if (!ping) failures.push(`Missing ping from ${rule.node} to ${rule.target}`);
    else if (ping.success_rate === null || ping.success_rate < rule.min_success_rate) {
      failures.push(`expected ping success >= ${rule.min_success_rate}%, got ${ping.success_rate ?? "unknown"}%`);
    }
    return outcome(`ping:${rule.node}:${rule.target}`, failures);
  });
}

function findParsedCommand(readResult, node, command) {
  return findDevice(readResult, node)?.commands?.find((item) => item.command === command);
}

function findPingCommand(readResult, node, target) {
  return findDevice(readResult, node)?.commands?.find((item) => item.command.trim().toLowerCase() === `ping ${target}`.toLowerCase());
}

function findDevice(readResult, node) {
  return (readResult.devices || []).find((device) => device.id === node || device.label === node);
}

function outcome(id, failures) {
  return {
    id,
    pass: failures.length === 0,
    message: failures.length === 0 ? "pass" : failures.join("; "),
  };
}
