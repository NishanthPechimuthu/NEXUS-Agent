import fs from 'node:fs';
import path from 'node:path';

/**
 * Bounded FIFO telemetry queue preventing unbounded memory or disk growth
 * during temporary network outages.
 */
export class BoundedTelemetryQueue {
  constructor({ maxItems = 120, maxBytes = 2 * 1024 * 1024, persistPath = null } = {}) {
    this.maxItems = maxItems;
    this.maxBytes = maxBytes;
    this.persistPath = persistPath;
    this.items = [];
    if (this.persistPath) {
      this._load();
    }
  }

  enqueue(sample) {
    this.items.push(sample);
    this._enforceBounds();
    this._persist();
  }

  peek() {
    return this.items.length > 0 ? this.items[0] : null;
  }

  shift() {
    const item = this.items.shift() || null;
    this._persist();
    return item;
  }

  size() {
    return this.items.length;
  }

  clear() {
    this.items = [];
    this._persist();
  }

  _enforceBounds() {
    while (this.items.length > this.maxItems) {
      this.items.shift();
    }
    while (this.items.length > 1 && Buffer.byteLength(JSON.stringify(this.items), 'utf8') > this.maxBytes) {
      this.items.shift();
    }
  }

  _load() {
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
      if (Array.isArray(parsed)) {
        this.items = parsed;
        this._enforceBounds();
      }
    } catch {
      this.items = [];
    }
  }

  _persist() {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true, mode: 0o750 });
      const tmp = `${this.persistPath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(this.items), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // Best-effort persistence; queue remains bounded in memory
    }
  }
}
