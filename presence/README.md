# FSA bot online status (Pi)

Makes the FSA bot show **Online** in Discord, 24/7. Cosmetic only: commands are answered by the
Cloudflare Worker, so if this stops, the dot goes grey and everything still works.

Runs on the Pi (`admin@overclocked-potato.local`) as the `fsa-presence` systemd service, in
`/home/admin/fsa-presence`. The bot token is in `/home/admin/fsa-presence/.env` (owner-only, chmod 600).

The log line "Application has an interaction endpoint URL set…" is expected: it confirms commands keep
going to the Worker, not here.

## Common jobs

```sh
ssh admin@overclocked-potato.local 'systemctl status fsa-presence'          # is it running?
ssh admin@overclocked-potato.local 'journalctl -u fsa-presence -n 30'       # recent log
ssh admin@overclocked-potato.local 'sudo systemctl restart fsa-presence'    # restart
```

**Changed the statuses (STATUSES in presence.py, one a day at 00:00 TCT) or code:** copy the files up, then restart.

```sh
scp presence/presence.py presence/requirements.txt admin@overclocked-potato.local:/home/admin/fsa-presence/
ssh admin@overclocked-potato.local 'cd fsa-presence && venv/bin/pip install -q -r requirements.txt && sudo systemctl restart fsa-presence'
```

**Reset the bot token:** put the new one in the root `.env`, `wrangler secret put DISCORD_BOT_TOKEN`
for the Worker, and copy it to the Pi without printing it:

```sh
grep '^DISCORD_BOT_TOKEN=' .env | ssh admin@overclocked-potato.local 'umask 077; cat > fsa-presence/.env && sudo systemctl restart fsa-presence'
```
