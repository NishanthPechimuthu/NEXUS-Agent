import http from 'node:http';
import https from 'node:https';

/**
 * Safe read-only Nginx health probe. Strictly enforces loopback URLs so internal
 * status endpoints are never probed on arbitrary external hosts.
 */
export function isLocalHealthUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    );
  } catch {
    return false;
  }
}

export async function collectNginxHealth(healthUrl = 'http://127.0.0.1/nginx-health') {
  if (!isLocalHealthUrl(healthUrl)) {
    return { status: 'unknown', httpStatus: 0, responseMs: 0 };
  }

  const parsed = new URL(healthUrl);
  const transport = parsed.protocol === 'https:' ? https : http;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const req = transport.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        timeout: 4000,
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => {
          if (chunks.length < 4) chunks.push(c);
        });
        res.on('end', () => {
          const responseMs = Date.now() - startedAt;
          const body = Buffer.concat(chunks).toString('utf8');
          const activeMatch = /Active connections:\s*(\d+)/i.exec(body);
          const status = res.statusCode >= 200 && res.statusCode < 400 ? 'healthy' : 'degraded';
          resolve({
            status,
            httpStatus: res.statusCode || 0,
            responseMs,
            ...(activeMatch ? { activeConnections: Number(activeMatch[1]) } : {}),
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 'unreachable', httpStatus: 0, responseMs: Date.now() - startedAt });
    });
    req.on('error', () => {
      resolve({ status: 'unreachable', httpStatus: 0, responseMs: Date.now() - startedAt });
    });
    req.end();
  });
}
