import os from 'node:os';

let prevSample = null;

function sumCpuTimes(cpus) {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

export function collectCpu(cpus = os.cpus()) {
  const current = sumCpuTimes(cpus);
  let usagePercent = 0;

  if (prevSample) {
    const deltaTotal = current.total - prevSample.total;
    const deltaIdle = current.idle - prevSample.idle;
    if (deltaTotal > 0) {
      usagePercent = ((deltaTotal - deltaIdle) / deltaTotal) * 100;
    }
  } else {
    usagePercent = current.total > 0 ? ((current.total - current.idle) / current.total) * 100 : 0;
  }

  prevSample = current;
  return {
    usagePercent: Number(Math.min(100, Math.max(0, usagePercent)).toFixed(1)),
    cores: Math.max(1, cpus.length),
  };
}

export function resetCpuBaseline() {
  prevSample = null;
}
