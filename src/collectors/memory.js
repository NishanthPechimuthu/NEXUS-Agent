import fs from 'node:fs';
import os from 'node:os';

export function parseMemInfo(content) {
  const map = {};
  for (const line of String(content || '').split('\n')) {
    const match = /^([A-Za-z_()]+):\s+(\d+)\s*kB/i.exec(line.trim());
    if (match) map[match[1]] = Number(match[2]) * 1024;
  }
  const totalBytes = map.MemTotal || 0;
  const availableBytes = map.MemAvailable ?? (map.MemFree || 0);
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const usagePercent = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
  return {
    usedBytes,
    totalBytes,
    usagePercent: Number(Math.min(100, Math.max(0, usagePercent)).toFixed(1)),
  };
}

export function collectMemory() {
  try {
    if (process.platform === 'linux' && fs.existsSync('/proc/meminfo')) {
      return parseMemInfo(fs.readFileSync('/proc/meminfo', 'utf8'));
    }
  } catch {
    // Fallback to os module below
  }
  const totalBytes = os.totalmem();
  const usedBytes = Math.max(0, totalBytes - os.freemem());
  const usagePercent = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
  return {
    usedBytes,
    totalBytes,
    usagePercent: Number(Math.min(100, Math.max(0, usagePercent)).toFixed(1)),
  };
}
