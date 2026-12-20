import crypto from 'node:crypto';

export const ALLOWED_OPERATIONS = new Set(['status', 'start', 'stop', 'restart']);
export const SERVICE_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,120}$/;

export function canonicalCommandPayload(cmd) {
  return JSON.stringify({
    commandId: cmd.commandId,
    deviceId: cmd.deviceId,
    organizationId: String(cmd.organizationId),
    serviceName: cmd.serviceName,
    operation: cmd.operation,
    issuedAt: new Date(cmd.issuedAt).toISOString(),
    expiresAt: new Date(cmd.expiresAt).toISOString(),
  });
}

export function computeCommandSignature(cmd, hmacSecret) {
  return crypto
    .createHmac('sha256', Buffer.from(String(hmacSecret), 'utf8'))
    .update(canonicalCommandPayload(cmd), 'utf8')
    .digest('hex');
}

export function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function signAgentRequest({ method, path, timestamp, nonce, bodyString }, hmacSecret) {
  const bodyHash = crypto.createHash('sha256').update(bodyString || '', 'utf8').digest('hex');
  const canonical = `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`;
  return crypto.createHmac('sha256', String(hmacSecret)).update(canonical, 'utf8').digest('hex');
}

export class ReplayCache {
  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
    this.seen = new Map();
  }

  has(commandId) {
    this.prune();
    return this.seen.has(commandId);
  }

  add(commandId, expiresAtMs = Date.now() + 5 * 60_000) {
    this.prune();
    if (this.seen.size >= this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      if (oldestKey) this.seen.delete(oldestKey);
    }
    this.seen.set(commandId, expiresAtMs);
  }

  prune() {
    const now = Date.now();
    for (const [key, exp] of this.seen.entries()) {
      if (exp < now) this.seen.delete(key);
    }
  }
}

export function verifyIncomingCommand({
  command,
  expectedDeviceId,
  expectedOrgId,
  hmacSecret,
  approvedServices,
  allowServiceControl,
  replayCache,
  nowMs = Date.now(),
}) {
  if (!command || typeof command !== 'object') {
    return { valid: false, reason: 'malformed_command' };
  }

  const requiredFields = [
    'commandId',
    'deviceId',
    'organizationId',
    'serviceName',
    'operation',
    'issuedAt',
    'expiresAt',
    'signature',
  ];
  for (const field of requiredFields) {
    if (!command[field]) return { valid: false, reason: `missing_${field}` };
  }

  if (command.deviceId !== expectedDeviceId) {
    return { valid: false, reason: 'wrong_target_device' };
  }

  if (expectedOrgId && String(command.organizationId) !== String(expectedOrgId)) {
    return { valid: false, reason: 'wrong_organization' };
  }

  if (!ALLOWED_OPERATIONS.has(command.operation)) {
    return { valid: false, reason: 'disallowed_operation' };
  }

  if (
    typeof command.serviceName !== 'string' ||
    !SERVICE_NAME_REGEX.test(command.serviceName) ||
    command.serviceName.includes('..')
  ) {
    return { valid: false, reason: 'invalid_service_name' };
  }

  if (!Array.isArray(approvedServices) || !approvedServices.includes(command.serviceName)) {
    return { valid: false, reason: 'service_not_in_allowlist' };
  }

  if (command.operation !== 'status' && !allowServiceControl) {
    return { valid: false, reason: 'service_control_disabled' };
  }

  const expiresAtMs = new Date(command.expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return { valid: false, reason: 'command_expired' };
  }

  if (replayCache && replayCache.has(command.commandId)) {
    return { valid: false, reason: 'replayed_command' };
  }

  const expectedSig = computeCommandSignature(command, hmacSecret);
  if (!timingSafeHexEqual(expectedSig, String(command.signature))) {
    return { valid: false, reason: 'invalid_signature' };
  }

  if (replayCache) {
    replayCache.add(command.commandId, expiresAtMs + 60_000);
  }

  return { valid: true };
}
