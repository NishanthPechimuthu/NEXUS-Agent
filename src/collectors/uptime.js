import os from 'node:os';

export function collectUptime() {
  const [l1, l5, l15] = os.loadavg();
  return {
    seconds: Math.round(os.uptime()),
    loadAvg1m: Number(l1.toFixed(2)),
    loadAvg5m: Number(l5.toFixed(2)),
    loadAvg15m: Number(l15.toFixed(2)),
  };
}
