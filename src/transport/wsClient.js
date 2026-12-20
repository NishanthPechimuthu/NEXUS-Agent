import WebSocket from 'ws';
import { computeBackoffMs } from './httpClient.js';
import { logger } from '../logger.js';

export class AgentWebSocketClient {
  constructor({ masterUrl, deviceId, deviceCredential, onCommand }) {
    this.masterUrl = String(masterUrl || '').replace(/\/+$/, '');
    this.deviceId = deviceId;
    this.deviceCredential = deviceCredential;
    this.onCommand = onCommand;
    this.ws = null;
    this.stopped = false;
    this.attempt = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
  }

  get wsUrl() {
    const base = this.masterUrl
      .replace(/^https:\/\//i, 'wss://')
      .replace(/^http:\/\//i, 'ws://');
    return `${base}/ws/agent?deviceId=${encodeURIComponent(this.deviceId)}`;
  }

  start() {
    this.stopped = false;
    this._connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    if (this.ws) {
      try {
        this.ws.close(1000, 'Agent shutting down');
      } catch {
        this.ws.terminate();
      }
      this.ws = null;
    }
  }

  _connect() {
    if (this.stopped) return;
    try {
      this.ws = new WebSocket(this.wsUrl, {
        headers: {
          'X-Nexus-Device-Id': this.deviceId,
          Authorization: `Bearer ${this.deviceCredential}`,
        },
        rejectUnauthorized: true,
        handshakeTimeout: 10_000,
      });
    } catch (err) {
      logger.warn('WebSocket construction failed', { error: err.message });
      this._scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      this.attempt = 0;
      logger.info('Connected to Master WebSocket');
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25_000);
    });

    this.ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'command' && msg.command && typeof this.onCommand === 'function') {
          await this.onCommand(msg.command);
        }
      } catch (err) {
        logger.warn('Failed to handle WebSocket message', { error: err.message });
      }
    });

    this.ws.on('close', (code, reason) => {
      clearInterval(this.pingTimer);
      logger.warn('Master WebSocket closed', { code, reason: String(reason || '') });
      if (code === 4403) {
        logger.error('Device rejected/revoked by Master; stopping WebSocket reconnect.');
        this.stopped = true;
        return;
      }
      this._scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      logger.warn('Master WebSocket error', { error: err.message });
    });
  }

  _scheduleReconnect() {
    if (this.stopped) return;
    const delayMs = computeBackoffMs(this.attempt, 2000, 60_000);
    this.attempt += 1;
    logger.info('Scheduling WebSocket reconnect', { delayMs, attempt: this.attempt });
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this._connect(), delayMs);
  }
}
