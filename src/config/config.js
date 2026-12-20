import fs from 'node:fs';
import path from 'node:path';

export const AGENT_VERSION = '1.0.0';

export const DEFAULT_PATHS = {
  configPath: process.env.NEXUS_CONFIG_PATH || '/etc/nexus-agent/config.json',
  credentialsPath: process.env.NEXUS_CREDENTIALS_PATH || '/etc/nexus-agent/credentials.json',
  queuePath: process.env.NEXUS_QUEUE_PATH || '/var/lib/nexus-agent/queue.json',
  helperPath: process.env.NEXUS_SERVICE_HELPER_PATH || '/usr/local/libexec/nexus-service-helper',
};

export function loadJsonFile(filePath, { requireRestrictiveMode = false } = {}) {
  if (!fs.existsSync(filePath)) return null;
  if (requireRestrictiveMode && process.platform === 'linux') {
    const stat = fs.statSync(filePath);
    // Reject world-readable/writable credential files
    if ((stat.mode & 0o007) !== 0) {
      throw new Error(
        `Insecure file permissions on ${filePath}. Expected 0600 or 0640, found ${(stat.mode & 0o777).toString(8)}.`
      );
    }
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

export function writeSecureJsonFile(filePath, data, mode = 0o600, ownership = null) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o750 });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  fs.chmodSync(tmpPath, mode);
  if (ownership && Number.isInteger(ownership.uid) && Number.isInteger(ownership.gid)) {
    fs.chownSync(tmpPath, ownership.uid, ownership.gid);
  }
  fs.renameSync(tmpPath, filePath);
}

export function loadAgentState() {
  const config = loadJsonFile(DEFAULT_PATHS.configPath) || {};
  const credentials = loadJsonFile(DEFAULT_PATHS.credentialsPath, {
    requireRestrictiveMode: true,
  });

  const masterUrl = process.env.NEXUS_MASTER_URL || config.masterUrl || '';
  return {
    masterUrl: masterUrl.replace(/\/+$/, ''),
    config,
    credentials,
    paths: DEFAULT_PATHS,
  };
}
