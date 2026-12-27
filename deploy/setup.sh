#!/usr/bin/env bash
# Sets up T display on a fresh Ubuntu 24.04 server, with https, a firewall and automatic updates.
# It is safe to run again. Your settings are kept.
#
#   sudo bash deploy/setup.sh your-site-address

set -euo pipefail

SITE="${1:-}"
REPO="https://github.com/chhayagain/t-display.git"
APP=/opt/t-display
SETTINGS=/etc/t-display.env

fail() { echo "Stopped: $1" >&2; exit 1; }
step() { echo; echo "==> $1"; }

[[ $EUID -eq 0 ]] || fail "run this with sudo"
[[ $SITE =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || fail "give the site address, like name.northcentralus.cloudapp.azure.com"

step "Installing Node 26 and Caddy"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq ca-certificates curl git gnupg ufw unattended-upgrades
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/caddy.gpg
chmod a+r /etc/apt/keyrings/*.gpg
echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_26.x nodistro main" \
  > /etc/apt/sources.list.d/nodesource.list
echo "deb [signed-by=/etc/apt/keyrings/caddy.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main" \
  > /etc/apt/sources.list.d/caddy.list
apt-get update -q
apt-get install -yq nodejs caddy

step "Turning on automatic security updates"
# Ubuntu's own updates are covered already. This adds Node and Caddy, and restarts the server
# at 08:00 UTC (3 or 4 AM in Boston) when an update needs it.
cat > /etc/apt/apt.conf.d/52t-display <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Origins-Pattern { "site=deb.nodesource.com"; "site=dl.cloudsmith.io"; };
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "08:00";
EOF

step "Setting up the firewall"
ufw allow OpenSSH > /dev/null
ufw allow 80/tcp > /dev/null
ufw allow 443/tcp > /dev/null
ufw --force enable

step "Downloading the app"
if [[ -d $APP/.git ]]; then
  git -C "$APP" pull --ff-only
else
  git clone "$REPO" "$APP"
fi
# The app runs as its own user, which can read the code but not change it.
id tdisplay > /dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin tdisplay

if [[ ! -f $SETTINGS ]]; then
  step "Your private settings"
  read -rp "Invite code, 12 or more letters, numbers or dashes (press Enter to make a random one): " code
  if [[ -z $code ]]; then
    code=$(node -e 'const { randomInt } = require("node:crypto"); const set = "abcdefghjkmnpqrstuvwxyz23456789"; console.log(Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => set[randomInt(set.length)]).join("")).join("-"))')
    echo "Your invite code is: $code"
  fi
  [[ $code =~ ^[A-Za-z0-9-]{12,}$ ]] || fail "the invite code needs 12 or more letters, numbers or dashes"
  read -rsp "MBTA key (it stays hidden while you paste it): " key
  echo
  read -rp "Contact email or website for the trip planner (optional): " contact
  # Only root can read this file.
  (umask 077; printf 'INVITE_CODE=%s\nMBTA_API_KEY=%s\nCONTACT=%s\nSESSION_DAYS=90\n' "$code" "$key" "$contact" > "$SETTINGS")
fi

step "Starting the app"
cat > /etc/systemd/system/t-display.service <<EOF
[Unit]
Description=T display
After=network-online.target
Wants=network-online.target

[Service]
User=tdisplay
WorkingDirectory=$APP
EnvironmentFile=$SETTINGS
Environment=NODE_ENV=production LISTEN_ON=127.0.0.1 PORT=3000
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
# A daily restart picks up Node updates. Nobody gets signed out.
RuntimeMaxSec=1d
MemoryMax=400M

# Limits what the app could touch if something went wrong.
NoNewPrivileges=true
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK

[Install]
WantedBy=multi-user.target
EOF

# Caddy gets the https certificate, renews it, and passes visitors on to the app.
cat > /etc/caddy/Caddyfile <<EOF
$SITE {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}
EOF

systemctl daemon-reload
systemctl enable --quiet t-display caddy
systemctl restart t-display caddy

for _ in {1..15}; do
  if curl -fsS -o /dev/null -H 'X-Forwarded-Proto: https' http://127.0.0.1:3000/ 2> /dev/null; then
    step "Done. Open https://$SITE"
    echo "The first visit can take a minute while the https certificate is made."
    exit 0
  fi
  sleep 1
done
journalctl -u t-display -n 20 --no-pager
fail "the app did not start. The lines above say why"
