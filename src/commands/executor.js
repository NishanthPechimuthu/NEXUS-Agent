import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { ALLOWED_OPERATIONS, SERVICE_NAME_REGEX } from '../crypto/commandAuth.js';

const execFileAsync = promisify(execFile);
const MAX_OUTPUT_BYTES = 3800;

export function sanitizeOutput(raw) {
  const cleaned = String(raw || '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim();
  if (cleaned.length <= MAX_OUTPUT_BYTES) return cleaned;
  return `${cleaned.slice(0, MAX_OUTPUT_BYTES)}\n...[truncated]`;
}

/**
 * Executes ONLY fixed systemd operations using fixed argument arrays (no shell interpolation).
 * For mutating operations (start/stop/restart), invokes the narrowly scoped helper binary
 * via `execFile` so the Agent process itself never runs as root.
 */
export async function executeApprovedServiceOperation({
  operation,
  serviceName,
  helperPath = '/usr/local/libexec/nexus-service-helper',
  execImpl = execFileAsync,
}) {
  if (!ALLOWED_OPERATIONS.has(operation)) {
    return {
      status: 'rejected',
      exitCode: -1,
      output: '',
      errorReason: `Operation "${operation}" is not permitted`,
    };
  }

  if (
    typeof serviceName !== 'string' ||
    !SERVICE_NAME_REGEX.test(serviceName) ||
    serviceName.includes('..')
  ) {
    return {
      status: 'rejected',
      exitCode: -1,
      output: '',
      errorReason: 'Service name failed validation',
    };
  }

  try {
    let commandBin;
    let args;

    if (operation === 'status') {
      commandBin = 'systemctl';
      args = ['status', '--no-pager', '--lines=20', `${serviceName}.service`];
    } else {
      if (!fs.existsSync(helperPath)) {
        return {
          status: 'failed',
          exitCode: 127,
          output: '',
          errorReason: `Service helper not installed at ${helperPath}`,
        };
      }
      commandBin = helperPath;
      args = [operation, serviceName];
    }

    const { stdout, stderr } = await execImpl(commandBin, args, {
      timeout: 15_000,
      maxBuffer: 64 * 1024,
      shell: false,
    });

    return {
      status: 'succeeded',
      exitCode: 0,
      output: sanitizeOutput(stdout || stderr || `${operation} completed`),
      errorReason: '',
    };
  } catch (err) {
    const exitCode = typeof err.code === 'number' ? err.code : 1;
    // Note: `systemctl status` exits with code 3 when a service is inactive (still readable status)
    if (operation === 'status' && exitCode === 3) {
      return {
        status: 'succeeded',
        exitCode: 3,
        output: sanitizeOutput(err.stdout || err.stderr || 'Service is inactive'),
        errorReason: '',
      };
    }
    return {
      status: 'failed',
      exitCode,
      output: sanitizeOutput(err.stdout || err.stderr || ''),
      errorReason: sanitizeOutput(err.message || 'Command execution failed').slice(0, 400),
    };
  }
}
