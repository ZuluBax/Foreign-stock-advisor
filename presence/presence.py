"""Keeps the FSA bot showing "Online" in Discord (owner, 2026-10-16).

The bot itself answers commands over HTTP on Cloudflare (worker/src/discord), which never holds a
gateway connection, so Discord shows it offline. This is the only thing that connects to the gateway:
it asks for no intents, reads nothing and answers nothing. Because the app has an Interactions
Endpoint URL, Discord keeps sending commands to the Worker, not here. If this stops, only the green
dot goes; every command still works.

Runs on the Pi as the fsa-presence systemd service (see presence/README.md).
"""

import logging
import os

import discord

STATUS_TEXT = "🏥 In hospital after flying with $50m in cash"


class Presence(discord.Client):
    async def on_ready(self) -> None:
        logging.info("Online as %s", self.user)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    token = os.environ.get("DISCORD_BOT_TOKEN", "").strip()
    if not token:
        raise SystemExit("DISCORD_BOT_TOKEN is missing (it lives in /home/admin/fsa-presence/.env)")
    client = Presence(
        intents=discord.Intents.none(),
        status=discord.Status.online,
        activity=discord.CustomActivity(name=STATUS_TEXT),
    )
    # discord.py reconnects by itself after network blips; systemd restarts it if it ever exits.
    client.run(token, log_handler=None)


if __name__ == "__main__":
    main()
