/**
 * Secure interactive pairing CLI for NEXUS Agent.
 *
 * Reads the one-time pairing token from stdin (or hidden prompt) so it is NOT
 * exposed in shell history or process arguments (`ps`).
 */
import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import { AGENT_VERSION, DEFAULT_PATHS, writeSecureJsonFile } from '../config/config.js';
import { detectPrimaryIp } from '../collectors/network.js';
import { MasterHttpClient } from '../transport/httpClient.js';

function detectOsInfo() {
  if (fs.existsSync('/etc/os-release')) {
    const raw = fs.readFileSync('/etc/os-release', 'utf8');
    const nameMatch = /^NAME="?(.*?)"?$/m.exec(raw);
    const verMatch = /^VERSION_ID="?(.*?)"?$/m.exec(raw);
    return {
      osName: nameMatch ? nameMatch[1] : os.platform(),
      osVersion: verMatch ? verMatch[1] : os.release(),
    };
  }
  return { osName: os.platform(), osVersion: os.release() };
}

function readHidden(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY,
    });
    if (process.stdin.isTTY) {
      process.stdout.write(promptText);
      const onData = (char) => {
        const str = String(char);
        if (str === '\n' || str === '\r' || str === '\u0004') {
          process.stdin.removeListener('data', onData);
          process.stdout.write('\n');
        } else {
          process.stdout.write('\b \b');
        }
      };
      process.stdin.on('data', onData);
      rl.question('', (answer) => {
        rl.close();
        resolve(answer.trim());
      });
    } else {
      let data = '';
      process.stdin.on('data', (chunk) => {
        data += chunk;
      });
      process.stdin.on('end', () => {
        rl.close();
        resolve(data.trim());
      });
    }
  });
}

function readPrompt(promptText, defaultValue = '') {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const suffix = defaultValue ? ` [${defaultValue}]` : '';
    rl.question(`${promptText}${suffix}: `, (ans) => {
      rl.close();
      resolve(ans.trim() || defaultValue);
    });
  });
}

async function main() {
  let masterUrl = process.env.NEXUS_MASTER_URL || '';
  if (!masterUrl) {
    masterUrl = await readPrompt('Master URL (e.g., https://nexus-master-api.example.com)');
  }
  masterUrl = masterUrl.replace(/\/+$/, '');

  if (!/^https:\/\//i.test(masterUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(masterUrl)) {
    throw new Error('Master URL must use HTTPS (HTTP allowed only for localhost testing).');
  }

  const pairingToken = await readHidden('One-time pairing token (input hidden): ');
  if (!pairingToken || pairingToken.length < 20) {
    throw new Error('Invalid or empty pairing token.');
  }

  const osInfo = detectOsInfo();
  const client = new MasterHttpClient({ masterUrl });
  const { data } = await client.request(
    'POST',
    '/api/agent/pair',
    {
      pairingToken,
      hostname: os.hostname(),
      osName: osInfo.osName,
      osVersion: osInfo.osVersion,
      arch: os.arch(),
      agentVersion: AGENT_VERSION,
      primaryIp: detectPrimaryIp(),
    },
    { authenticated: false }
  );

  // Write non-secret config
  writeSecureJsonFile(
    DEFAULT_PATHS.configPath,
    {
      masterUrl,
      deviceId: data.deviceId,
      organizationId: data.organizationId,
      pairedAt: new Date().toISOString(),
    },
    0o640
  );

  // Write long-term device credential and HMAC signing secret with strict 0600 permissions
  writeSecureJsonFile(
    DEFAULT_PATHS.credentialsPath,
    {
      deviceId: data.deviceId,
      organizationId: data.organizationId,
      deviceCredential: data.deviceCredential,
      hmacSecret: data.hmacSecret,
      credentialVersion: data.credentialVersion,
    },
    0o600
  );

  process.stdout.write(
    `Pairing succeeded.\nDevice ID: ${data.deviceId}\nCredentials saved to ${DEFAULT_PATHS.credentialsPath} (mode 0600).\nStart the daemon with: sudo systemctl enable --now nexus-agent\n`
  );
}

main().catch((err) => {
  process.stderr.write(`Pairing failed: ${err.message}\n`);
  process.exit(1);
});
