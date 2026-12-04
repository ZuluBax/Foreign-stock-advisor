#!/usr/bin/env bash
# Run on the Pi: ssh -t overclocked-potato /home/admin/tfsfa-watchdog/set-token.sh
# Asks for the Cloudflare token without showing it, checks it, saves it readable only by you.
set -euo pipefail
cd "$(dirname "$0")"
ACCOUNT=c10ef50af497dced2090645cca6455da # worker/wrangler.jsonc account_id ("flightadvisor")
read -rsp "Paste the Cloudflare API token (hidden), then Enter: " TOKEN; echo
TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
[ -n "$TOKEN" ] || { echo "No token given; nothing changed."; exit 1; }
echo "Got ${#TOKEN} characters (a Cloudflare token is usually 40-ish)."

# The header goes in on stdin so the token never shows in the process list.
cf() { printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -s -A tfsfa-recorder-watchdog/1.0 -H @- "$1"; }

# 1) Is it a real, active token at all? (Account-owned tokens are checked on the account instead.)
USER_CHECK="$(cf https://api.cloudflare.com/client/v4/user/tokens/verify)"
ACCT_CHECK="$(cf "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/tokens/verify")"
if ! grep -q '"success": *true' <<<"$USER_CHECK" && ! grep -q '"success": *true' <<<"$ACCT_CHECK"; then
  echo "Cloudflare doesn't recognise that token at all: it was probably not copied in full,"
  echo "or it was deleted. Make a new one and paste it again. Nothing changed."
  exit 1
fi
# 2) Can it see THIS worker? (Read-only, changes nothing.)
SCHED="$(cf "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/scripts/tfsfa-api/schedules")"
if ! grep -q '"success": *true' <<<"$SCHED"; then
  echo "The token is real, but it can't reach the tfsfa-api worker in the 'flightadvisor' account."
  echo "Most likely it was made in a different Cloudflare account, or lacks Workers Scripts: Edit."
  echo "Cloudflare said: $(grep -o '"message":"[^"]*"' <<<"$SCHED" | head -1)"
  echo "Nothing changed."
  exit 1
fi
umask 077
[ -f .env ] && cp .env ".env.bak-$(date +%F-%H%M%S)"
printf 'CLOUDFLARE_API_TOKEN=%s\n' "$TOKEN" > .env
chmod 600 .env
echo "Saved. Token works. Watchdog will use it on its next run (every 5 min)."
