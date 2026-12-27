#!/usr/bin/env bash
# Gets the latest code from GitHub and restarts the app:  sudo bash /opt/t-display/deploy/update.sh

set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run this with sudo" >&2; exit 1; }

git -C /opt/t-display pull --ff-only
systemctl restart t-display
sleep 3
systemctl is-active --quiet t-display && echo "Updated and running." && exit 0

journalctl -u t-display -n 20 --no-pager
echo "The app did not start. The lines above say why." >&2
exit 1
