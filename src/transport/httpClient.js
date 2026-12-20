import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { signAgentRequest } from '../crypto/commandAuth.js';

export function computeBackoffMs(attempt, baseMs = 1500, maxMs = 60_000) {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const jitter = Math.random() * 0.35 * exp;
  return Math.round(Math.min(maxMs, exp + jitter));
}

export class MasterHttpClient {
  constructor({ masterUrl, deviceId = null, deviceCredential = null, hmacSecret = null }) {
    this.masterUrl = String(masterUrl || '').replace(/\/+$/, '');
    this.deviceId = deviceId;
    this.deviceCredential = deviceCredential;
    this.hmacSecret = hmacSecret;
  }

  setCredentials({ deviceId, deviceCredential, hmacSecret }) {
    this.deviceId = deviceId;
    this.deviceCredential = deviceCredential;
    this.hmacSecret = hmacSecret;
  }

  async request(method, path, body = null, { authenticated = true, timeoutMs = 12_000 } = {}) {
    const url = new URL(`${this.masterUrl}${path}`);
    const isHttps = url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const bodyString = body !== null ? JSON.stringify(body) : '';

    const headers = {
      Accept: 'application/json',
      'User-Agent': 'nexus-agent/1.0.0',
    };

    if (body !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyString, 'utf8');
    }

    if (authenticated && this.deviceId && this.deviceCredential) {
      headers['X-Nexus-Device-Id'] = this.deviceId;
      headers.Authorization = `Bearer ${this.deviceCredential}`;
      if (this.hmacSecret) {
        const timestamp = String(Date.now());
        const nonce = crypto.randomBytes(12).toString('hex');
        headers['X-Nexus-Timestamp'] = timestamp;
        headers['X-Nexus-Nonce'] = nonce;
        headers['X-Nexus-Signature'] = signAgentRequest(
          { method, path: url.pathname, timestamp, nonce, bodyString },
          this.hmacSecret
        );
      }
    }

    return new Promise((resolve, reject) => {
      const req = transport.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method,
          headers,
          timeout: timeoutMs,
          // Always enforce TLS certificate validation
          rejectUnauthorized: true,
          ...(isHttps ? { minVersion: 'TLSv1.2' } : {}),
        },
        (res) => {
          const chunks = [];
          let totalBytes = 0;
          res.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes <= 256 * 1024) chunks.push(chunk);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = text ? JSON.parse(text) : {};
            } catch {
              const err = new Error(`Invalid JSON response from Master (HTTP ${res.statusCode})`);
              err.statusCode = res.statusCode;
              return reject(err);
            }
            if (res.statusCode >= 200 && res.statusCode < 300) {
              return resolve({ statusCode: res.statusCode, data: json });
            }
            const err = new Error(json?.error?.message || `Master returned HTTP ${res.statusCode}`);
            err.statusCode = res.statusCode;
            err.code = json?.error?.code;
            return reject(err);
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`Request to Master timed out after ${timeoutMs}ms`));
      });
      req.on('error', reject);
      if (bodyString) req.write(bodyString);
      req.end();
    });
  }
}
