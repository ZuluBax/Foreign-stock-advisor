#!/usr/bin/env python3
"""Recorder watchdog: the automatic version of "npx wrangler triggers deploy".

The worker's per-minute cron has stopped on its own before (2026-09-24) and nothing inside the
worker can notice, because the check would run in that same cron. This runs elsewhere (the Pi,
every 5 min from a systemd timer): when the recorder hasn't saved for STALE_MIN minutes it
re-registers the cron triggers with Cloudflare, the same PUT wrangler's triggers deploy sends.

When YATA itself is down the re-register is harmless but can't help, so it is retried at most
once per COOLDOWN_MIN instead of on every run.

Standard library only (the Pi has no Node and no pip packages for this).
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

API_BASE = os.environ.get("TFSFA_API_BASE", "https://tfsfa-api.flightadvisor.workers.dev")
ACCOUNT_ID = "c10ef50af497dced2090645cca6455da"  # worker/wrangler.jsonc "account_id"
SCRIPT_NAME = "tfsfa-api"  # worker/wrangler.jsonc "name"
# Must equal worker/wrangler.jsonc triggers.crons: a PUT replaces the whole list
# (test_watchdog.py fails if they drift apart).
CRONS = ["* * * * *", "*/1 * * * *"]
STALE_MIN = 30
COOLDOWN_MIN = 60
# Cloudflare answers Python's default urllib User-Agent with 403.
USER_AGENT = "tfsfa-recorder-watchdog/1.0"
STATE_FILE = os.environ.get(
    "TFSFA_WATCHDOG_STATE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "state.json")
)


def log(msg):
    print(msg, flush=True)  # systemd's journal adds the timestamp


def recorder_late_minutes(last_run_at_ms, now_ms):
    """Minutes since the recorder last saved, or None if the server didn't say."""
    if not isinstance(last_run_at_ms, (int, float)) or isinstance(last_run_at_ms, bool):
        return None
    return (now_ms - last_run_at_ms) / 60_000


def should_kick(late_min, last_kick_ms, now_ms):
    if late_min is None or late_min < STALE_MIN:
        return False
    return last_kick_ms is None or now_ms - last_kick_ms >= COOLDOWN_MIN * 60_000


def http_json(url, method="GET", body=None, token=None, timeout=20):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("User-Agent", USER_AGENT)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.load(res)


def kick_triggers(token, put=http_json):
    url = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}/schedules"
    res = put(url, method="PUT", body=[{"cron": c} for c in CRONS], token=token)
    if not res.get("success"):
        raise RuntimeError(f"Cloudflare said no: {res.get('errors')}")


def load_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_state(state):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, STATE_FILE)


def run(now_ms, token, get=http_json, put=http_json, state=None, save=save_state):
    """One check. Returns an exit code: 0 fine/handled, 1 something needs a human."""
    state = load_state() if state is None else state
    try:
        stock = get(f"{API_BASE}/api/stock")
    except (urllib.error.URLError, TimeoutError, ValueError) as e:
        # Our own server unreachable is a different problem; re-registering the cron won't fix it.
        log(f"Could not read {API_BASE}/api/stock: {e}")
        return 0
    late = recorder_late_minutes(stock.get("recorderLastRunAt"), now_ms)
    if late is None:
        log("Server gave no recorderLastRunAt; nothing to judge.")
        return 0
    if not should_kick(late, state.get("lastKickAt"), now_ms):
        if late >= STALE_MIN:
            log(f"Recorder {late:.0f} min behind; already re-registered within {COOLDOWN_MIN} min, waiting.")
        return 0
    failing = stock.get("recorderFeedFailingSince")
    why = "YATA reported failing" if isinstance(failing, (int, float)) else "cron may have stopped"
    if not token:
        log(f"Recorder {late:.0f} min behind ({why}) but CLOUDFLARE_API_TOKEN is not set: cannot fix.")
        return 1
    log(f"Recorder {late:.0f} min behind ({why}); re-registering cron triggers {CRONS}.")
    try:
        kick_triggers(token, put=put)
    except (urllib.error.URLError, TimeoutError, ValueError, RuntimeError) as e:
        # Still record the attempt so a broken token doesn't retry every 5 min.
        log(f"Re-register failed: {e}")
        save({**state, "lastKickAt": now_ms, "lastKickOk": False})
        return 1
    save({**state, "lastKickAt": now_ms, "lastKickOk": True})
    log("Re-registered. Same as 'npx wrangler triggers deploy'.")
    return 0


if __name__ == "__main__":
    sys.exit(run(int(time.time() * 1000), os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()))
