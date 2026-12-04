"""Run: python3 -m unittest discover -s scripts/recorder-watchdog"""
import json
import os
import re
import unittest
import urllib.error

import watchdog as w

MIN = 60_000
NOW = 1_800_000_000_000


class Recorder:
    """Fake Cloudflare PUT that records what it was sent."""

    def __init__(self, response=None, error=None):
        self.calls = []
        self.response = {"success": True} if response is None else response
        self.error = error

    def __call__(self, url, method="GET", body=None, token=None):
        self.calls.append({"url": url, "method": method, "body": body, "token": token})
        if self.error:
            raise self.error
        return self.response


def stock(late_min, failing=None):
    return lambda url: {"recorderLastRunAt": NOW - late_min * MIN, "recorderFeedFailingSince": failing}


class RunTests(unittest.TestCase):
    def setUp(self):
        self.saved = []

    def run_once(self, get, put, state=None, token="tok"):
        return w.run(NOW, token, get=get, put=put, state=state or {}, save=self.saved.append)

    def test_fresh_recorder_does_nothing(self):
        put = Recorder()
        self.assertEqual(self.run_once(stock(29), put), 0)
        self.assertEqual(put.calls, [])
        self.assertEqual(self.saved, [])

    def test_30_min_behind_sends_the_same_put_as_wrangler(self):
        put = Recorder()
        self.assertEqual(self.run_once(stock(30), put), 0)
        self.assertEqual(len(put.calls), 1)
        call = put.calls[0]
        self.assertEqual(call["method"], "PUT")
        self.assertEqual(
            call["url"],
            "https://api.cloudflare.com/client/v4/accounts/c10ef50af497dced2090645cca6455da/workers/scripts/tfsfa-api/schedules",
        )
        self.assertEqual(call["body"], [{"cron": "* * * * *"}, {"cron": "*/1 * * * *"}])
        self.assertEqual(call["token"], "tok")
        self.assertEqual(self.saved, [{"lastKickAt": NOW, "lastKickOk": True}])

    def test_also_kicks_during_a_yata_outage(self):
        # The cron can stop during a YATA outage too; only the cooldown limits retries.
        put = Recorder()
        self.run_once(stock(45, failing=NOW - 45 * MIN), put)
        self.assertEqual(len(put.calls), 1)

    def test_cooldown_blocks_a_second_kick_within_an_hour(self):
        put = Recorder()
        self.assertEqual(self.run_once(stock(90), put, state={"lastKickAt": NOW - 59 * MIN}), 0)
        self.assertEqual(put.calls, [])
        self.run_once(stock(90), put, state={"lastKickAt": NOW - 60 * MIN})
        self.assertEqual(len(put.calls), 1)

    def test_missing_token_reports_failure_without_calling(self):
        put = Recorder()
        self.assertEqual(self.run_once(stock(40), put, token=""), 1)
        self.assertEqual(put.calls, [])

    def test_cloudflare_refusal_is_a_failure_and_still_starts_the_cooldown(self):
        put = Recorder(response={"success": False, "errors": [{"code": 10000, "message": "Authentication error"}]})
        self.assertEqual(self.run_once(stock(40), put), 1)
        self.assertEqual(self.saved, [{"lastKickAt": NOW, "lastKickOk": False}])

    def test_cloudflare_http_error_is_a_failure(self):
        put = Recorder(error=urllib.error.HTTPError("u", 403, "Forbidden", None, None))
        self.assertEqual(self.run_once(stock(40), put), 1)
        self.assertEqual(self.saved[0]["lastKickOk"], False)

    def test_our_server_unreachable_does_not_kick(self):
        def down(url):
            raise urllib.error.URLError("no route")

        put = Recorder()
        self.assertEqual(self.run_once(down, put), 0)
        self.assertEqual(put.calls, [])

    def test_no_timestamp_does_not_kick(self):
        put = Recorder()
        for bad in ({}, {"recorderLastRunAt": None}, {"recorderLastRunAt": "123"}, {"recorderLastRunAt": True}):
            self.run_once(lambda url, bad=bad: bad, put)
        self.assertEqual(put.calls, [])


class ConfigTests(unittest.TestCase):
    def test_matches_wrangler_config(self):
        # A PUT replaces every schedule, so a drift here would silently drop a cron.
        path = os.path.join(os.path.dirname(__file__), "..", "..", "worker", "wrangler.jsonc")
        with open(path) as f:
            text = "\n".join(line for line in f if not line.lstrip().startswith("//"))
        cfg = json.loads(re.sub(r",(\s*[}\]])", r"\1", text))
        self.assertEqual(w.CRONS, cfg["triggers"]["crons"])
        self.assertEqual(w.ACCOUNT_ID, cfg["account_id"])
        self.assertEqual(w.SCRIPT_NAME, cfg["name"])


if __name__ == "__main__":
    unittest.main()
