import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCommandSignature,
  ReplayCache,
  verifyIncomingCommand,
} from '../src/crypto/commandAuth.js';
import { executeApprovedServiceOperation } from '../src/commands/executor.js';
import { BoundedTelemetryQueue } from '../src/transport/queue.js';

function makeSignedCommand(overrides = {}, secret = 'test-hmac-secret') {
  const base = {
    commandId: 'cmd_test_001',
    deviceId: 'dev_001',
    organizationId: 'org_001',
    serviceName: 'nginx',
    operation: 'status',
    issuedAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
  base.signature = computeCommandSignature(base, secret);
  return base;
}

describe('Agent command authentication, replay protection & executor', () => {
  it('accepts a valid signed command for an approved service', () => {
    const cache = new ReplayCache();
    const cmd = makeSignedCommand();
    const res = verifyIncomingCommand({
      command: cmd,
      expectedDeviceId: 'dev_001',
      expectedOrgId: 'org_001',
      hmacSecret: 'test-hmac-secret',
      approvedServices: ['nginx'],
      allowServiceControl: false,
      replayCache: cache,
    });
    assert.equal(res.valid, true);
  });

  it('rejects replayed command IDs', () => {
    const cache = new ReplayCache();
    const cmd = makeSignedCommand({ commandId: 'cmd_replay_1' });
    const opts = {
      command: cmd,
      expectedDeviceId: 'dev_001',
      expectedOrgId: 'org_001',
      hmacSecret: 'test-hmac-secret',
      approvedServices: ['nginx'],
      allowServiceControl: true,
      replayCache: cache,
    };
    assert.equal(verifyIncomingCommand(opts).valid, true);
    const second = verifyIncomingCommand(opts);
    assert.equal(second.valid, false);
    assert.equal(second.reason, 'replayed_command');
  });

  it('rejects wrong target device, expired commands, unapproved services, and bad signatures', () => {
    const wrongDev = verifyIncomingCommand({
      command: makeSignedCommand({ deviceId: 'dev_other' }),
      expectedDeviceId: 'dev_001',
      expectedOrgId: 'org_001',
      hmacSecret: 'test-hmac-secret',
      approvedServices: ['nginx'],
      allowServiceControl: true,
    });
    assert.equal(wrongDev.reason, 'wrong_target_device');

    const expired = verifyIncomingCommand({
      command: makeSignedCommand({ expiresAt: new Date(Date.now() - 5000).toISOString() }),
      expectedDeviceId: 'dev_001',
      expectedOrgId: 'org_001',
      hmacSecret: 'test-hmac-secret',
      approvedServices: ['nginx'],
      allowServiceControl: true,
    });
    assert.equal(expired.reason, 'command_expired');

    const unapproved = verifyIncomingCommand({
      command: makeSignedCommand({ serviceName: 'sshd' }),
      expectedDeviceId: 'dev_001',
      expectedOrgId: 'org_001',
      hmacSecret: 'test-hmac-secret',
      approvedServices: ['nginx'],
      allowServiceControl: true,
    });
    assert.equal(unapproved.reason, 'service_not_in_allowlist');

    const disabledControl = verifyIncomingCommand({
      command: makeSignedCommand({ operation: 'restart' }),
      expectedDeviceId: 'dev_001',
      expectedOrgId: 'org_001',
      hmacSecret: 'test-hmac-secret',
      approvedServices: ['nginx'],
      allowServiceControl: false,
    });
    assert.equal(disabledControl.reason, 'service_control_disabled');

    const badSig = verifyIncomingCommand({
      command: { ...makeSignedCommand(), operation: 'stop' },
      expectedDeviceId: 'dev_001',
      expectedOrgId: 'org_001',
      hmacSecret: 'test-hmac-secret',
      approvedServices: ['nginx'],
      allowServiceControl: true,
    });
    assert.equal(badSig.reason, 'invalid_signature');
  });

  it('uses fixed argument arrays with shell=false in executor', async () => {
    let captured = null;
    const mockExec = async (bin, args, opts) => {
      captured = { bin, args, opts };
      return { stdout: 'active (running)', stderr: '' };
    };
    const res = await executeApprovedServiceOperation({
      operation: 'status',
      serviceName: 'nginx',
      execImpl: mockExec,
    });
    assert.equal(res.status, 'succeeded');
    assert.equal(captured.bin, 'systemctl');
    assert.deepEqual(captured.args, ['status', '--no-pager', '--lines=20', 'nginx.service']);
    assert.equal(captured.opts.shell, false);
  });

  it('rejects disallowed operations and shell-injection service names', async () => {
    const r1 = await executeApprovedServiceOperation({ operation: 'exec', serviceName: 'nginx' });
    assert.equal(r1.status, 'rejected');

    const r2 = await executeApprovedServiceOperation({ operation: 'status', serviceName: 'nginx;id' });
    assert.equal(r2.status, 'rejected');
  });

  it('bounds telemetry queue size cleanly', () => {
    const q = new BoundedTelemetryQueue({ maxItems: 3 });
    q.enqueue({ id: 1 });
    q.enqueue({ id: 2 });
    q.enqueue({ id: 3 });
    q.enqueue({ id: 4 });
    assert.equal(q.size(), 3);
    assert.deepEqual(q.peek(), { id: 2 });
  });
});
