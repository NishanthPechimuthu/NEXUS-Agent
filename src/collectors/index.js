import crypto from 'node:crypto';
import { AGENT_VERSION } from '../config/config.js';
import { collectCpu } from './cpu.js';
import { collectMemory } from './memory.js';
import { collectDisk } from './disk.js';
import { collectNetwork } from './network.js';
import { collectUptime } from './uptime.js';
import { collectSystemdServices } from './systemd.js';
import { collectNginxHealth } from './nginx.js';

/**
 * Runs ONLY the collectors enabled by the Master-approved MonitoringConfiguration.
 * Disabled modules are neither collected nor transmitted.
 */
export async function runEnabledCollectors(monitoringConfig = {}) {
  const collectors = monitoringConfig.collectors || {};
  const payload = {
    sampleId: `smp_${crypto.randomBytes(10).toString('hex')}`,
    collectedAt: new Date().toISOString(),
    agentVersion: AGENT_VERSION,
    collectorHealth: {},
  };

  if (collectors.cpu) {
    try {
      payload.cpu = collectCpu();
      payload.collectorHealth.cpu = 'ok';
    } catch (err) {
      payload.collectorHealth.cpu = `error:${err.message.slice(0, 40)}`;
    }
  }

  if (collectors.memory) {
    try {
      payload.memory = collectMemory();
      payload.collectorHealth.memory = 'ok';
    } catch (err) {
      payload.collectorHealth.memory = `error:${err.message.slice(0, 40)}`;
    }
  }

  if (collectors.disk) {
    try {
      payload.disk = await collectDisk(monitoringConfig.diskMounts || ['/']);
      payload.collectorHealth.disk = 'ok';
    } catch (err) {
      payload.collectorHealth.disk = `error:${err.message.slice(0, 40)}`;
    }
  }

  if (collectors.network) {
    try {
      payload.network = collectNetwork({
        allowedInterfaces: monitoringConfig.networkInterfaces || [],
        includeIpAddresses: monitoringConfig.includeIpAddresses !== false,
      });
      payload.collectorHealth.network = 'ok';
    } catch (err) {
      payload.collectorHealth.network = `error:${err.message.slice(0, 40)}`;
    }
  }

  if (collectors.uptime) {
    try {
      payload.uptime = collectUptime();
      payload.collectorHealth.uptime = 'ok';
    } catch (err) {
      payload.collectorHealth.uptime = `error:${err.message.slice(0, 40)}`;
    }
  }

  if (collectors.nginx && monitoringConfig.nginxHealthUrl) {
    try {
      payload.nginx = await collectNginxHealth(monitoringConfig.nginxHealthUrl);
      payload.collectorHealth.nginx = 'ok';
    } catch (err) {
      payload.collectorHealth.nginx = `error:${err.message.slice(0, 40)}`;
    }
  }

  if (collectors.systemd && Array.isArray(monitoringConfig.approvedServices) && monitoringConfig.approvedServices.length > 0) {
    try {
      payload.services = await collectSystemdServices(monitoringConfig.approvedServices);
      payload.collectorHealth.systemd = 'ok';
    } catch (err) {
      payload.collectorHealth.systemd = `error:${err.message.slice(0, 40)}`;
    }
  }

  return payload;
}
