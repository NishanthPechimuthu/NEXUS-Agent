import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { collectCpu, resetCpuBaseline } from '../src/collectors/cpu.js';
import { parseMemInfo } from '../src/collectors/memory.js';
import { parseDfOutput } from '../src/collectors/disk.js';
import { parseProcNetDev } from '../src/collectors/network.js';
import { parseSystemctlShow } from '../src/collectors/systemd.js';
import { isLocalHealthUrl } from '../src/collectors/nginx.js';
import { runEnabledCollectors } from '../src/collectors/index.js';

describe('Agent collectors', () => {
  it('computes CPU usage percentage from delta samples', () => {
    resetCpuBaseline();
    const s1 = collectCpu([
      { times: { user: 100, nice: 0, sys: 100, idle: 800, irq: 0 } },
    ]);
    assert.equal(s1.cores, 1);
    assert.ok(s1.usagePercent >= 0 && s1.usagePercent <= 100);

    const s2 = collectCpu([
      { times: { user: 150, nice: 0, sys: 150, idle: 850, irq: 0 } },
    ]);
    // delta total = 150, delta idle = 50 => 66.7%
    assert.equal(s2.usagePercent, 66.7);
  });

  it('parses /proc/meminfo accurately', () => {
    const sample = `MemTotal:       8000000 kB\nMemFree:        1000000 kB\nMemAvailable:   3000000 kB\n`;
    const res = parseMemInfo(sample);
    assert.equal(res.totalBytes, 8000000 * 1024);
    assert.equal(res.usedBytes, 5000000 * 1024);
    assert.equal(res.usagePercent, 62.5);
  });

  it('parses df output and filters to allowed mounts', () => {
    const sample = [
      'Filesystem     1B-blocks     Used    Avail Use% Mounted on',
      '/dev/sda1   100000000000 40000000000 60000000000  40% /',
      '/dev/sdb1   200000000000 50000000000 150000000000 25% /data',
    ].join('\n');
    const rootOnly = parseDfOutput(sample, ['/']);
    assert.equal(rootOnly.length, 1);
    assert.equal(rootOnly[0].mount, '/');
    assert.equal(rootOnly[0].usagePercent, 40);
  });

  it('parses /proc/net/dev and skips loopback', () => {
    const sample = [
      'Inter-|   Receive |  Transmit',
      ' face |bytes packets errs drop fifo frame compressed multicast|bytes packets',
      '    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0',
      '  eth0: 55555 100 0 0 0 0 0 0 77777 120 0 0 0 0 0 0',
    ].join('\n');
    const map = parseProcNetDev(sample);
    assert.equal(map.has('lo'), false);
    assert.deepEqual(map.get('eth0'), { rxBytes: 55555, txBytes: 77777 });
  });

  it('parses systemctl show output safely', () => {
    const sample = 'ActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=1234\n';
    const res = parseSystemctlShow(sample, 'nginx');
    assert.deepEqual(res, {
      serviceName: 'nginx',
      activeState: 'active',
      subState: 'running',
      enabledState: 'enabled',
      pid: 1234,
    });
  });

  it('allows only loopback URLs for Nginx health probes', () => {
    assert.equal(isLocalHealthUrl('http://127.0.0.1/nginx-health'), true);
    assert.equal(isLocalHealthUrl('http://localhost:8080/status'), true);
    assert.equal(isLocalHealthUrl('https://evil.example.com/status'), false);
    assert.equal(isLocalHealthUrl('http://169.254.169.254/latest/meta-data'), false);
  });

  it('does not collect or transmit disabled collectors', async () => {
    const payload = await runEnabledCollectors({
      collectors: {
        cpu: false,
        memory: false,
        disk: false,
        network: false,
        uptime: true,
        nginx: false,
        systemd: false,
      },
    });
    assert.equal(payload.cpu, undefined);
    assert.equal(payload.memory, undefined);
    assert.equal(payload.disk, undefined);
    assert.equal(payload.network, undefined);
    assert.equal(payload.nginx, undefined);
    assert.equal(payload.services, undefined);
    assert.ok(payload.uptime);
  });
});
