#!/usr/bin/env bash
# NEXUS Agent Uninstall Script
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Error: run uninstall.sh with sudo/root." >&2
  exit 1
fi

read -r -p "Remove NEXUS Agent service and application files? [y/N] " CONFIRM
if [[ "${CONFIRM}" != "y" && "${CONFIRM}" != "Y" ]]; then
  echo "Uninstall cancelled."
  exit 0
fi

systemctl disable --now nexus-agent || true
rm -f /etc/systemd/system/nexus-agent.service
rm -f /usr/local/bin/nexus-agent-pair
rm -f /usr/local/libexec/nexus-service-helper
rm -rf /opt/nexus-agent
systemctl daemon-reload

read -r -p "Also delete configuration, credentials (/etc/nexus-agent), and queue (/var/lib/nexus-agent)? [y/N] " PURGE
if [[ "${PURGE}" == "y" || "${PURGE}" == "Y" ]]; then
  rm -rf /etc/nexus-agent /var/lib/nexus-agent /etc/polkit-1/rules.d/50-nexus-agent.rules
  echo "Removed configuration and state directories."
fi

echo "NEXUS Agent uninstalled. Remember to revoke the device in the NEXUS Master console."
