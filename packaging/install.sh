#!/usr/bin/env bash
# NEXUS Agent Installer for Ubuntu / Debian Linux
# Run as root: sudo bash packaging/install.sh
set -euo pipefail

AGENT_USER="nexus-agent"
INSTALL_DIR="/opt/nexus-agent"
CONFIG_DIR="/etc/nexus-agent"
STATE_DIR="/var/lib/nexus-agent"
HELPER_DEST="/usr/local/libexec/nexus-service-helper"
UNIT_DEST="/etc/systemd/system/nexus-agent.service"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT_SRC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ $EUID -ne 0 ]]; then
  echo "Error: run this installer with sudo/root privileges." >&2
  exit 1
fi

# Validate supported OS
if [[ -f /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  if [[ "${ID:-}" != "ubuntu" && "${ID:-}" != "debian" ]]; then
    echo "Error: unsupported OS '${ID:-unknown}'. Only Ubuntu and Debian are supported." >&2
    exit 1
  fi
  echo "Detected OS: ${PRETTY_NAME:-$ID}"
else
  echo "Error: /etc/os-release not found." >&2
  exit 1
fi

# Validate Node.js >= 20
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 20) is required. Install Node.js 20+ and re-run." >&2
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if (( NODE_MAJOR < 20 )); then
  echo "Error: Node.js >= 20 required, found $(node -v)." >&2
  exit 1
fi

if ! command -v systemctl >/dev/null 2>&1; then
  echo "Error: systemd (systemctl) is required." >&2
  exit 1
fi

read -r -p "Install NEXUS Agent to ${INSTALL_DIR} under dedicated user '${AGENT_USER}'? [y/N] " CONFIRM
if [[ "${CONFIRM}" != "y" && "${CONFIRM}" != "Y" ]]; then
  echo "Installation cancelled."
  exit 0
fi

# Create dedicated unprivileged service account
if ! id -u "${AGENT_USER}" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "${AGENT_USER}"
  echo "Created system user: ${AGENT_USER}"
fi

# Create directories with restrictive permissions
mkdir -p "${INSTALL_DIR}" "${CONFIG_DIR}" "${STATE_DIR}" /usr/local/libexec
chown root:"${AGENT_USER}" "${CONFIG_DIR}"
chmod 0750 "${CONFIG_DIR}"
chown "${AGENT_USER}":"${AGENT_USER}" "${STATE_DIR}"
chmod 0750 "${STATE_DIR}"

# Copy agent application files
cp -r "${AGENT_SRC_DIR}/src" "${INSTALL_DIR}/"
cp "${AGENT_SRC_DIR}/package.json" "${INSTALL_DIR}/"
if [[ -d "${AGENT_SRC_DIR}/node_modules" ]]; then
  cp -r "${AGENT_SRC_DIR}/node_modules" "${INSTALL_DIR}/"
else
  echo "Installing agent production dependencies..."
  (cd "${INSTALL_DIR}" && npm install --omit=dev --no-audit --no-fund)
fi
chown -R root:"${AGENT_USER}" "${INSTALL_DIR}"
chmod -R u=rwX,g=rX,o= "${INSTALL_DIR}"

# Install service allowlist and narrowly scoped helper
if [[ ! -f "${CONFIG_DIR}/allowed-services" ]]; then
  touch "${CONFIG_DIR}/allowed-services"
  chown root:"${AGENT_USER}" "${CONFIG_DIR}/allowed-services"
  chmod 0640 "${CONFIG_DIR}/allowed-services"
fi

install -m 0755 -o root -g root "${SCRIPT_DIR}/nexus-service-helper" "${HELPER_DEST}"
install -m 0644 -o root -g root "${SCRIPT_DIR}/nexus-agent.service" "${UNIT_DEST}"

# Convenience wrapper for secure interactive pairing (runs as root so it can write
# /etc/nexus-agent/{config,credentials}.json and chown them to nexus-agent)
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

echo ""
echo "NEXUS Agent installed successfully."
echo "Next steps:"
echo "  1. Pair with Master (token input is hidden):"
echo "     sudo nexus-agent-pair"
echo "  2. Enable and start service:"
echo "     sudo systemctl enable --now nexus-agent"
echo "  3. Inspect status and logs:"
echo "     sudo systemctl status nexus-agent"
echo "     sudo journalctl -u nexus-agent -f"
echo "  4. (Optional) Populate /etc/nexus-agent/allowed-services and install polkit rule"
echo "     from ${SCRIPT_DIR}/polkit-nexus-agent.rules for approved service control."
