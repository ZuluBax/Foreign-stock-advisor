"""Keeps the FSA bot showing "Online" in Discord (owner, 2026-10-16).

The bot itself answers commands over HTTP on Cloudflare (worker/src/discord), which never holds a
gateway connection, so Discord shows it offline. This is the only thing that connects to the gateway:
it asks for no intents, reads nothing and answers nothing. Because the app has an Interactions
Endpoint URL, Discord keeps sending commands to the Worker, not here. If this stops, only the green
dot goes; every command still works.

Runs on the Pi as the fsa-presence systemd service (see presence/README.md).
"""

import asyncio
import logging
import os
from datetime import datetime, timedelta, timezone

import discord

# One a day, changing at 00:00 TCT (= UTC), in this order. Picked from the date, not at random, so a
# restart mid-day keeps today's status instead of jumping to another one.
STATUSES = [
    "✈️ Counting plushies in Mexico",
    "💊 Waiting for the Xanax restock in Japan",
    "🏥 In hospital after flying with $50m in cash",
    "🛂 Dodging muggers at Torn City airport",
    "🌸 Smuggling flowers since 2004",
    "🧳 Packing 29 plushies into one suitcase",
    "👴 Asking Chedburn for more flights",
    "🐪 Hunting Camel plushies in the UAE",
    "🏔️ Stuck at Swiss customs with 29 Edelweiss",
    "🚔 Busting out of jail to catch my flight",
    "💸 Mugged in Mexico. Again.",
    "😴 Snoozing on the long flight to South Africa",
    "🐼 Smuggling Panda plushies out of China",
    "⚡ Out of energy, still at the airport",
]


def status_for(day: datetime) -> str:
    return STATUSES[day.date().toordinal() % len(STATUSES)]


def activity_now() -> discord.CustomActivity:
    return discord.CustomActivity(name=status_for(datetime.now(timezone.utc)))


class Presence(discord.Client):
    async def setup_hook(self) -> None:
        # setup_hook runs once per process; on_ready runs again after every reconnect, which would
        # start a second daily loop.
        asyncio.create_task(self.change_daily())

    async def on_ready(self) -> None:
        # A full reconnect resends the status given at startup, which may be days old by now.
        await self.change_presence(status=discord.Status.online, activity=activity_now())
        logging.info("Online as %s · status today: %s", self.user, activity_now().name)

    async def change_daily(self) -> None:
        while True:
            now = datetime.now(timezone.utc)
            midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=5, microsecond=0)
            await asyncio.sleep((midnight - now).total_seconds())
            try:
                await self.change_presence(status=discord.Status.online, activity=activity_now())
                logging.info("Status today: %s", activity_now().name)
            except Exception:
                # Mid-reconnect: keep the loop alive; on_ready sets today's status once it's back.
                logging.exception("Couldn't change today's status")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    token = os.environ.get("DISCORD_BOT_TOKEN", "").strip()
    if not token:
        raise SystemExit("DISCORD_BOT_TOKEN is missing (it lives in /home/admin/fsa-presence/.env)")
    client = Presence(
        intents=discord.Intents.none(),
        status=discord.Status.online,
        activity=activity_now(),
    )
    # discord.py reconnects by itself after network blips; systemd restarts it if it ever exits.
    client.run(token, log_handler=None)


if __name__ == "__main__":
    main()
