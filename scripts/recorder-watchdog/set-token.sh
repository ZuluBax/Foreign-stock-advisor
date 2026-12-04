#!/usr/bin/env bash
# Run on the Pi: ssh -t overclocked-potato /home/admin/tfsfa-watchdog/set-token.sh
# Asks for the Cloudflare token without showing it, checks it, saves it readable only by you.
set -euo pipefail
cd "$(dirname "$0")"
read -rsp "Paste the Cloudflare API token (hidden), then Enter: " TOKEN; echo
[ -n "$TOKEN" ] || { echo "No token given; nothing changed."; exit 1; }
# Read the worker's schedules: proves the token works and can see this worker, changes nothing.
# Header comes in on stdin so the token never shows in the process list.
if ! printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -sf -A tfsfa-recorder-watchdog/1.0 -H @- \
  https://api.cloudflare.com/client/v4/accounts/c10ef50af497dced2090645cca6455da/workers/scripts/tfsfa-api/schedules \
  | grep -q '"success":true'; then
  echo "Cloudflare refused that token for tfsfa-api; nothing changed. Check it has Workers Scripts: Edit."
  exit 1
fi
umask 077
[ -f .env ] && cp .env ".env.bak-$(date +%F-%H%M%S)"
printf 'CLOUDFLARE_API_TOKEN=%s\n' "$TOKEN" > .env
chmod 600 .env
echo "Saved. Token works. Watchdog will use it on its next run (every 5 min)."
