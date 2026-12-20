import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function parseDfOutput(stdout, allowedMounts = ['/']) {
  const lines = String(stdout || '').trim().split('\n').slice(1);
  const results = [];
  const allowAll = !Array.isArray(allowedMounts) || allowedMounts.length === 0;
  const mountSet = new Set(allowedMounts || []);

  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const totalBytes = Number(parts[1]);
    const usedBytes = Number(parts[2]);
    const mount = parts[5];
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;
    if (!allowAll && !mountSet.has(mount)) continue;

    const usagePercent = Number(Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)).toFixed(1));
    results.push({ mount, usedBytes, totalBytes, usagePercent });
  }
  return results;
}

export async function collectDisk(allowedMounts = ['/'], execImpl = execFileAsync) {
  const { stdout } = await execImpl('df', ['-B1', '--output=source,size,used,avail,pcent,target'], {
    timeout: 5000,
    shell: false,
  });
  return {
    filesystems: parseDfOutput(stdout, allowedMounts),
  };
}
