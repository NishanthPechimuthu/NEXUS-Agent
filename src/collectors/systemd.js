import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SERVICE_NAME_REGEX } from '../crypto/commandAuth.js';

const execFileAsync = promisify(execFile);

const VALID_ACTIVE_STATES = new Set([
  'active',
  'inactive',
  'failed',
  'activating',
  'deactivating',
  'reloading',
]);

export function parseSystemctlShow(stdout, serviceName) {
  const props = {};
  for (const line of String(stdout || '').split('\n')) {
    const idx = line.indexOf('=');
    if (idx > 0) props[line.slice(0, idx)] = line.slice(idx + 1).trim();
  }
  const activeState = VALID_ACTIVE_STATES.has(props.ActiveState) ? props.ActiveState : 'unknown';
  const pidNum = Number.parseInt(props.MainPID, 10);
  return {
    serviceName,
    activeState,
    subState: props.SubState || 'unknown',
    enabledState: props.UnitFileState || 'unknown',
    pid: Number.isFinite(pidNum) && pidNum > 0 ? pidNum : null,
  };
}

export async function collectSystemdServices(approvedServices = [], execImpl = execFileAsync) {
  const results = [];
  for (const serviceName of approvedServices) {
    if (!SERVICE_NAME_REGEX.test(serviceName) || serviceName.includes('..')) continue;
    try {
      const { stdout } = await execImpl(
        'systemctl',
        [
          'show',
          `${serviceName}.service`,
          '--property=ActiveState,SubState,UnitFileState,MainPID',
          '--no-pager',
        ],
        { timeout: 5000, shell: false }
      );
      results.push(parseSystemctlShow(stdout, serviceName));
    } catch {
      results.push({
        serviceName,
        activeState: 'unknown',
        subState: 'unreachable',
        enabledState: 'unknown',
        pid: null,
      });
    }
  }
  return results;
}
