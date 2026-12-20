# NEXUS Agent Installation Guide (Ubuntu & Debian)

> **Verification Status:** All installer scripts, `systemd` units, helper binaries, and `polkit` templates are implemented under `agent/packaging/` and syntax-checked with `bash -n`. They have **not yet been executed on clean Ubuntu or Debian VMs** inside the offline build sandbox. Complete a clean-VM test and record evidence in [TRACK.md](file:///home/nishanth/Project/NEXUS/TRACK.md) before treating an installation as production-certified.

## 1. Prerequisites

| Requirement | Minimum / Supported |
|---|---|
| Operating System | Ubuntu 22.04 / 24.04 LTS or Debian 12+ |
| Runtime | Node.js `>= 20.0.0` (LTS recommended) |
| Service Manager | `systemd` (`systemctl` & `journald`) |
| Network | Outbound HTTPS (`443`) and WSS (`443`) to your deployed NEXUS Master URL |
| Inbound Ports | **None required** (works behind NAT and firewalls) |
| Privileges | `root` / `sudo` for install, pairing setup, upgrade, and uninstall only; the running daemon executes as unprivileged user `nexus-agent` |

Verify prerequisites on the target VM before installing:

```bash
cat /etc/os-release
node -v
systemctl --version
```

If Node.js 20+ is not installed, install it from your organization's approved package repository (such as NodeSource LTS or Debian/Ubuntu packages) before continuing.

## 2. Filesystem Layout & Permissions

| Path | Owner / Group | Mode | Purpose |
|---|---|---|---|
| `/opt/nexus-agent` | `root:nexus-agent` | `0750` (dirs) / `0640` (files) | Agent application code and production `node_modules` |
| `/etc/nexus-agent` | `root:nexus-agent` | `0750` | Protected configuration directory |
| `/etc/nexus-agent/config.json` | `nexus-agent:nexus-agent` | `0640` | Non-secret Master URL, `deviceId`, `organizationId` |
| `/etc/nexus-agent/credentials.json` | `nexus-agent:nexus-agent` | `0600` | Long-term `deviceCredential` and per-device `hmacSecret` (Agent refuses startup if world-readable) |
| `/etc/nexus-agent/allowed-services` | `root:nexus-agent` | `0640` | Explicit local allowlist of `systemd` unit names permitted for control |
| `/var/lib/nexus-agent` | `nexus-agent:nexus-agent` | `0750` | Bounded offline telemetry retry queue (`queue.json`, max 120 items / 2 MB) |
| `/usr/local/libexec/nexus-service-helper` | `root:root` | `0755` | Narrowly scoped helper allowing only `start\|stop\|restart` on units listed in `allowed-services` |
| `/usr/local/bin/nexus-agent-pair` | `root:root` | `0755` | Wrapper for secure interactive pairing with hidden token input |
| `/etc/systemd/system/nexus-agent.service` | `root:root` | `0644` | Hardened `systemd` service unit |

## 3. Install the Agent

Copy the `agent/` release directory to the target VM, then run the interactive installer:

```bash
cd NEXUS-Agent
sudo bash packaging/install.sh
```

The installer performs these steps:
1. Confirms the OS is Ubuntu or Debian, Node.js is `>= 20`, and `systemd` is present.
2. Prompts for explicit confirmation before modifying the system.
3. Creates the dedicated system account `nexus-agent` (`--system --no-create-home --shell /usr/sbin/nologin`).
4. Creates `/opt/nexus-agent`, `/etc/nexus-agent`, and `/var/lib/nexus-agent` with restrictive ownership and permissions.
5. Copies `src/`, `package.json`, and production dependencies.
6. Installs `/usr/local/libexec/nexus-service-helper`, `/etc/nexus-agent/allowed-services` (empty by default), `/etc/systemd/system/nexus-agent.service`, and `/usr/local/bin/nexus-agent-pair`.
7. Runs `systemctl daemon-reload`.

## 4. Pair the Agent with NEXUS Master

Do **not** pass the pairing token as a command-line argument (it would leak into shell history and `ps`).

1. In the NEXUS Master web console, navigate to **Devices → Add Device**, choose an environment, and copy the one-time pairing token (shown once, valid for `PAIRING_TOKEN_TTL_MINUTES`, default 15 minutes).
2. On the target VM, run:
   ```bash
   sudo nexus-agent-pair
   ```
3. Enter your deployed public **Master URL** (must use `https://...`; `http://` is permitted only for `localhost`/`127.0.0.1` testing).
4. Paste the one-time pairing token at the hidden prompt.

On success:
- The Master atomically consumes the token hash once and issues a separate long-term `deviceCredential` and `hmacSecret`.
- `config.json` (`0640`) and `credentials.json` (`0600`) are written under `/etc/nexus-agent/`.
- The pairing token is never saved to disk and cannot be reused.

## 5. Enable, Start & Verify the Service

```bash
sudo systemctl enable --now nexus-agent
sudo systemctl status nexus-agent
```

Check live logs through `journald`:

```bash
sudo journalctl -u nexus-agent -f
```

Run the built-in health/configuration check:

```bash
sudo -u nexus-agent env \
  NEXUS_CONFIG_PATH=/etc/nexus-agent/config.json \
  NEXUS_CREDENTIALS_PATH=/etc/nexus-agent/credentials.json \
  node /opt/nexus-agent/src/index.js --health
```

Expected output:

```json
{
  "status": "configured",
  "agentVersion": "1.0.0",
  "deviceId": "dev_...",
  "masterUrl": "https://nexus-master-api.example.com",
  "timestamp": "..."
}
```

Confirm the device switches to **Online** in the Master console with a fresh heartbeat timestamp.

## 6. Configure Monitoring & Optional Service Control

By default, `/etc/nexus-agent/allowed-services` is empty and `allowServiceControl` is disabled on the Master—meaning **zero** mutating service operations are permitted until explicitly configured on **both** sides.

### Enable read-only monitoring
In the Master console, open **Devices → `<device>` → Configuration** and toggle only the required collectors (`cpu`, `memory`, `disk`, `network`, `uptime`, `nginx`, `systemd`). For Nginx health checks, only loopback URLs (`http://127.0.0.1/...` or `http://localhost/...`) are accepted.

### Enable approved `systemd` service control (optional)
1. Add only the exact approved unit names (one per line, no `.service` suffix) to `/etc/nexus-agent/allowed-services`:
   ```bash
   sudo tee /etc/nexus-agent/allowed-services <<'EOF'
   nginx
   EOF
   sudo chown root:nexus-agent /etc/nexus-agent/allowed-services
   sudo chmod 0640 /etc/nexus-agent/allowed-services
   ```
2. Copy and edit `agent/packaging/polkit-nexus-agent.rules` to `/etc/polkit-1/rules.d/50-nexus-agent.rules`, listing those exact `.service` units inside `allowedUnits`. Never grant wildcard unit management.
3. In the Master console, open **Devices → `<device>` → Configuration**, add the same unit names to **Approved systemd Services**, and enable **Allow start / stop / restart operations**.

> Every command still requires explicit UI confirmation, a fresh TOTP step-up code, valid HMAC-SHA256 signature, unexpired timestamp, unique command ID (replay-checked), and local allowlist match.

## 7. Credential Rotation, Re-Pairing & Revocation

- **Rotate Credential:** In the Master console (**Device Detail → Rotate Credential** with TOTP step-up), the old credential is invalidated immediately, any active WebSocket is closed, and a new one-time pairing token is issued. Re-run `sudo nexus-agent-pair` and restart the service (`sudo systemctl restart nexus-agent`).
- **Revoke Device:** In the Master console (**Device Detail → Revoke Device** with TOTP step-up), the Agent is permanently rejected (`403`/`4403`) and stops reconnecting.

## 8. Upgrade Procedure

Run from the new versioned `agent/` release directory:

```bash
cd agent
sudo bash packaging/upgrade.sh
```

`upgrade.sh`:
1. Backs up `/opt/nexus-agent` to `/opt/nexus-agent.bak.<timestamp>`.
2. Stops `nexus-agent`.
3. Replaces application files and refreshes production dependencies while **preserving** `/etc/nexus-agent/` (`config.json`, `credentials.json`, `allowed-services`).
4. Updates `/usr/local/libexec/nexus-service-helper` and `/etc/systemd/system/nexus-agent.service`.
5. Reloads `systemd`, starts `nexus-agent`, and displays service status.

To roll back, stop `nexus-agent`, restore the backup directory to `/opt/nexus-agent`, and run `sudo systemctl start nexus-agent`.

## 9. Uninstall Procedure

```bash
sudo bash agent/packaging/uninstall.sh
```

The script asks for confirmation before stopping/disabling the service and removing `/opt/nexus-agent`, the unit file, `nexus-agent-pair`, and `nexus-service-helper`. A second prompt asks whether to also purge `/etc/nexus-agent`, `/var/lib/nexus-agent`, and `/etc/polkit-1/rules.d/50-nexus-agent.rules`.

After uninstalling, revoke the device in the NEXUS Master console so its record cannot be re-used.

## 10. Troubleshooting

| Symptom | Likely Cause & Resolution |
|---|---|
| `Agent is not paired` | `/etc/nexus-agent/credentials.json` is missing. Run `sudo nexus-agent-pair`. |
| `Insecure file permissions on credentials.json` | File is world-readable/writable. Run `sudo chown nexus-agent:nexus-agent /etc/nexus-agent/credentials.json && sudo chmod 0600 /etc/nexus-agent/credentials.json`. |
| `Pairing token has already been used` / `expired` / `invalid` | Pairing tokens are single-use and short-lived. Generate a fresh token in the Master console. |
| `Device rejected/revoked by Master` (WS `4403` / HTTP `403`) | Device was revoked or its credential was rotated. Verify status in the Master console and re-pair if intended. |
| WebSocket closes repeatedly | Check outbound `443` access and Master URL (`https://`). Telemetry and command polling continue safely over HTTPS fallback with bounded retry queue. |
| `service_not_in_allowlist` or exit code `77` | Add the unit name to both the Master console `approvedServices` list and `/etc/nexus-agent/allowed-services` on the VM. |
| `Service helper not installed` (exit code `127`) | Confirm `/usr/local/libexec/nexus-service-helper` exists and has mode `0755`. Re-run `install.sh` or `upgrade.sh`. |
| Nginx health check reports `unknown` | Ensure `nginxHealthUrl` points strictly to `127.0.0.1` or `localhost`. |
| Device shows `Offline` in console | Check `systemctl status nexus-agent`, `journalctl -u nexus-agent -n 50`, and outbound connectivity. Remember `Offline` does not necessarily mean the VM is powered off. |
