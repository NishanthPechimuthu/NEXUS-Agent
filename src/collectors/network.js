import fs from 'node:fs';
import os from 'node:os';

export function parseProcNetDev(content) {
  const counters = new Map();
  const lines = String(content || '').split('\n').slice(2);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [namePart, rest] = trimmed.split(':');
    if (!namePart || !rest) continue;
    const name = namePart.trim();
    if (name === 'lo') continue;
    const cols = rest.trim().split(/\s+/);
    if (cols.length < 9) continue;
    counters.set(name, {
      rxBytes: Number(cols[0]) || 0,
      txBytes: Number(cols[8]) || 0,
    });
  }
  return counters;
}

export function collectNetwork({ allowedInterfaces = [], includeIpAddresses = true } = {}) {
  let counters = new Map();
  try {
    if (process.platform === 'linux' && fs.existsSync('/proc/net/dev')) {
      counters = parseProcNetDev(fs.readFileSync('/proc/net/dev', 'utf8'));
    }
  } catch {
    counters = new Map();
  }

  const osIfaces = os.networkInterfaces();
  const filterSet = new Set(allowedInterfaces || []);
  const names = new Set([...counters.keys(), ...Object.keys(osIfaces).filter((n) => n !== 'lo')]);

  const interfaces = [];
  for (const name of names) {
    if (filterSet.size > 0 && !filterSet.has(name)) continue;
    const stats = counters.get(name) || { rxBytes: 0, txBytes: 0 };
    let ipv4 = '';
    if (includeIpAddresses && osIfaces[name]) {
      const v4 = osIfaces[name].find((addr) => addr.family === 'IPv4' && !addr.internal);
      if (v4) ipv4 = v4.address;
    }
    interfaces.push({ name, rxBytes: stats.rxBytes, txBytes: stats.txBytes, ipv4 });
  }

  return { interfaces };
}

export function detectPrimaryIp() {
  const osIfaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(osIfaces)) {
    if (name === 'lo' || !list) continue;
    const v4 = list.find((addr) => addr.family === 'IPv4' && !addr.internal);
    if (v4) return v4.address;
  }
  return '';
}
