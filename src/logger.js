const REDACTED = new Set([
  'pairingtoken',
  'devicecredential',
  'hmacsecret',
  'token',
  'authorization',
  'signature',
]);

function redact(meta, depth = 0) {
  if (depth > 4 || meta === null || meta === undefined) return meta;
  if (typeof meta !== 'object') return meta;
  if (Array.isArray(meta)) return meta.slice(0, 16).map((item) => redact(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    out[k] = REDACTED.has(k.toLowerCase()) ? '[REDACTED]' : redact(v, depth + 1);
  }
  return out;
}

function log(level, message, meta = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    service: 'nexus-agent',
    msg: message,
    ...(Object.keys(meta).length > 0 ? { meta: redact(meta) } : {}),
  });
  if (level === 'error') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const logger = {
  info: (msg, meta) => log('info', msg, meta),
  warn: (msg, meta) => log('warn', msg, meta),
  error: (msg, meta) => log('error', msg, meta),
  debug: (msg, meta) => {
    if (process.env.NEXUS_LOG_LEVEL === 'debug') log('debug', msg, meta);
  },
};
