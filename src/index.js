import os from 'node:os';
import { AGENT_VERSION, loadAgentState } from './config/config.js';
import { logger } from './logger.js';
import { runEnabledCollectors } from './collectors/index.js';
import { detectPrimaryIp } from './collectors/network.js';
import { ReplayCache, verifyIncomingCommand } from './crypto/commandAuth.js';
import { executeApprovedServiceOperation } from './commands/executor.js';
import { BoundedTelemetryQueue } from './transport/queue.js';
import { computeBackoffMs, MasterHttpClient } from './transport/httpClient.js';
import { AgentWebSocketClient } from './transport/wsClient.js';

async function runHealthCheck() {
  try {
    const state = loadAgentState();
    const configured = Boolean(
      state.masterUrl && state.credentials?.deviceId && state.credentials?.deviceCredential
    );

    if (!configured) {
      process.stdout.write(
        JSON.stringify({
          status: 'unpaired',
          agentVersion: AGENT_VERSION,
          deviceId: state.credentials?.deviceId || null,
          masterUrl: state.masterUrl || null,
          timestamp: new Date().toISOString(),
        }) + '\n'
      );
      process.exit(1);
    }

    const client = new MasterHttpClient({
      masterUrl: state.masterUrl,
      deviceId: state.credentials.deviceId,
      deviceCredential: state.credentials.deviceCredential,
      hmacSecret: state.credentials.hmacSecret,
    });

    let masterReachable = false;
    let authValid = false;
    let masterError = null;
    try {
      await client.request('GET', '/api/agent/config', null, { timeoutMs: 5000 });
      masterReachable = true;
      authValid = true;
    } catch (err) {
      masterReachable = Boolean(err.statusCode);
      masterError = err.message;
    }

    const healthy = configured && masterReachable && authValid;
    process.stdout.write(
      JSON.stringify({
        status: healthy ? 'healthy' : 'degraded',
        agentVersion: AGENT_VERSION,
        deviceId: state.credentials.deviceId,
        masterUrl: state.masterUrl,
        masterReachable,
        authValid,
        ...(masterError ? { error: masterError } : {}),
        timestamp: new Date().toISOString(),
      }) + '\n'
    );
    process.exit(healthy ? 0 : 1);
  } catch (err) {
    process.stderr.write(JSON.stringify({ status: 'error', error: err.message }) + '\n');
    process.exit(1);
  }
}

if (process.argv.includes('--health')) {
  runHealthCheck();
} else {
  startDaemon().catch((err) => {
    logger.error('Fatal NEXUS Agent error', { error: err.message });
    process.exit(1);
  });
}

async function startDaemon() {
  const state = loadAgentState();
  if (!state.masterUrl || !state.credentials?.deviceId || !state.credentials?.deviceCredential) {
    logger.error('Agent is not paired. Run `nexus-agent-pair` to complete one-time pairing.');
    process.exit(1);
  }

  const { deviceId, organizationId, deviceCredential, hmacSecret } = state.credentials;
  const httpClient = new MasterHttpClient({
    masterUrl: state.masterUrl,
    deviceId,
    deviceCredential,
    hmacSecret,
  });

  const queue = new BoundedTelemetryQueue({
    maxItems: 120,
    maxBytes: 2 * 1024 * 1024,
    persistPath: state.paths.queuePath,
  });

  const replayCache = new ReplayCache(500);
  let monitoringConfig = {
    collectionIntervalSeconds: 30,
    collectors: { cpu: true, memory: true, disk: true, network: true, uptime: true, nginx: false, systemd: false },
    diskMounts: ['/'],
    networkInterfaces: [],
    includeIpAddresses: true,
    approvedServices: [],
    allowServiceControl: false,
    configVersion: 0,
  };

  let stopped = false;
  let flushAttempt = 0;

  async function refreshConfig() {
    try {
      const { data } = await httpClient.request('GET', '/api/agent/config');
      if (data?.configuration) {
        monitoringConfig = data.configuration;
        logger.info('Monitoring configuration synchronized', {
          configVersion: monitoringConfig.configVersion,
          intervalSec: monitoringConfig.collectionIntervalSeconds,
        });
      }
    } catch (err) {
      logger.warn('Failed to refresh monitoring configuration', { error: err.message });
    }
  }

  async function handleCommand(command) {
    const check = verifyIncomingCommand({
      command,
      expectedDeviceId: deviceId,
      expectedOrgId: organizationId,
      hmacSecret,
      approvedServices: monitoringConfig.approvedServices || [],
      allowServiceControl: Boolean(monitoringConfig.allowServiceControl),
      replayCache,
    });

    if (!check.valid) {
      logger.warn('Rejected incoming command', {
        commandId: command?.commandId,
        reason: check.reason,
      });
      if (command?.commandId) {
        try {
          await httpClient.request('POST', `/api/agent/commands/${encodeURIComponent(command.commandId)}/result`, {
            status: 'rejected',
            exitCode: -1,
            output: '',
            errorReason: check.reason,
          });
        } catch {
          // Best-effort rejection report
        }
      }
      return;
    }

    try {
      await httpClient.request('POST', `/api/agent/commands/${encodeURIComponent(command.commandId)}/result`, {
        status: 'executing',
      });
    } catch {
      // Proceed cautiously even if intermediate executing ack failed
    }

    logger.info('Executing approved service command', {
      commandId: command.commandId,
      serviceName: command.serviceName,
      operation: command.operation,
    });

    const result = await executeApprovedServiceOperation({
      operation: command.operation,
      serviceName: command.serviceName,
      helperPath: state.paths.helperPath,
    });

    try {
      await httpClient.request('POST', `/api/agent/commands/${encodeURIComponent(command.commandId)}/result`, result);
      logger.info('Reported command result to Master', {
        commandId: command.commandId,
        status: result.status,
        exitCode: result.exitCode,
      });
    } catch (err) {
      logger.error('Failed to report command result', { commandId: command.commandId, error: err.message });
    }
  }

  async function flushQueue() {
    while (!stopped && queue.size() > 0) {
      const sample = queue.peek();
      try {
        const { data } = await httpClient.request('POST', '/api/agent/telemetry', sample);
        queue.shift();
        flushAttempt = 0;
        if (data?.configVersion && data.configVersion !== monitoringConfig.configVersion) {
          await refreshConfig();
        }
      } catch (err) {
        if (err.statusCode === 403) {
          logger.error('Agent credential rejected/revoked by Master. Stopping daemon.', { code: err.code });
          stopped = true;
          return;
        }
        const backoff = computeBackoffMs(flushAttempt, 1500, 60_000);
        flushAttempt += 1;
        logger.warn('Telemetry delivery failed; sample retained in bounded queue', {
          error: err.message,
          queueSize: queue.size(),
          nextRetryMs: backoff,
        });
        return;
      }
    }
  }

  async function heartbeatLoop() {
    if (stopped) return;
    try {
      const { data } = await httpClient.request('POST', '/api/agent/heartbeat', {
        agentVersion: AGENT_VERSION,
        hostname: os.hostname(),
        primaryIp: detectPrimaryIp(),
      });
      if (Array.isArray(data?.commands)) {
        for (const cmd of data.commands) {
          await handleCommand(cmd);
        }
      }
    } catch (err) {
      if (err.statusCode === 403) {
        logger.error('Agent revoked by Master during heartbeat. Stopping.');
        stopped = true;
        return;
      }
      logger.warn('Heartbeat failed', { error: err.message });
    }
    if (!stopped) setTimeout(heartbeatLoop, 20_000);
  }

  async function telemetryLoop() {
    if (stopped) return;
    try {
      const sample = await runEnabledCollectors(monitoringConfig);
      queue.enqueue(sample);
      await flushQueue();
    } catch (err) {
      logger.warn('Telemetry collection cycle error', { error: err.message });
    }
    const intervalMs = Math.max(10, Math.min(300, monitoringConfig.collectionIntervalSeconds || 30)) * 1000;
    if (!stopped) setTimeout(telemetryLoop, intervalMs);
  }

  logger.info('NEXUS Agent starting', { version: AGENT_VERSION, deviceId, masterUrl: state.masterUrl });
  await refreshConfig();

  const wsClient = new AgentWebSocketClient({
    masterUrl: state.masterUrl,
    deviceId,
    deviceCredential,
    onCommand: handleCommand,
  });
  wsClient.start();

  heartbeatLoop();
  telemetryLoop();

  const shutdown = (signal) => {
    logger.info(`Received ${signal}; stopping NEXUS Agent`);
    stopped = true;
    wsClient.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
