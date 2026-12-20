#!/usr/bin/env bash
# NEXUS Agent Upgrade Script (preserves /etc/nexus-agent credentials & config)
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Error: run upgrade.sh with sudo/root." >&2
  exit 1
fi

INSTALL_DIR="/opt/nexus-agent"
BACKUP_DIR="/opt/nexus-agent.bak.$(date +%Y%m%d%H%M%S)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT_SRC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "Backing up existing installation to ${BACKUP_DIR}..."
cp -a "${INSTALL_DIR}" "${BACKUP_DIR}"

echo "Stopping nexus-agent..."
systemctl stop nexus-agent || true

rm -rf "${INSTALL_DIR}/src"
cp -r "${AGENT_SRC_DIR}/src" "${INSTALL_DIR}/"
cp "${AGENT_SRC_DIR}/package.json" "${INSTALL_DIR}/"
(cd "${INSTALL_DIR}" && npm install --omit=dev --no-audit --no-fund)
chown -R root:nexus-agent "${INSTALL_DIR}"
chmod -R u=rwX,g=rX,o= "${INSTALL_DIR}"

install -m 0755 -o root -g root "${SCRIPT_DIR}/nexus-service-helper" /usr/local/libexec/nexus-service-helper
install -m 0644 -o root -g root "${SCRIPT_DIR}/nexus-agent.service" /etc/systemd/system/nexus-agent.service

cat <<'EOF' > /usr/local/bin/nexus-agent-pair
#!/usr/bin/env bash
set -euo pipefail
exec env \
  NEXUS_CONFIG_PATH=/etc/nexus-agent/config.json \
  NEXUS_CREDENTIALS_PATH=/etc/nexus-agent/credentials.json \
  /usr/bin/node /opt/nexus-agent/src/cli/pair.js
EOF
chmod 0755 /usr/local/bin/nexus-agent-pair

systemctl daemon-reload
systemctl start nexus-agent
systemctl --no-pager status nexus-agent
echo "Upgrade complete. Previous version backed up at ${BACKUP_DIR}."
