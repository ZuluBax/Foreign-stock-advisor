-- Trip reports sent by players' userscripts when they land abroad (2026-09-25, owner decision: kept in
-- the browser AND sent here, with a "share trip reports" switch in the panel, on by default).
-- What was on the shelves the moment a real player landed, and when their flight left and arrived:
-- ground truth for "did the leave-at advice work", which feed data alone can't show.
-- Only what the player's own Torn pages showed; no key, no money, nothing about other players.
CREATE TABLE trip_reports (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  country      TEXT NOT NULL,
  method       TEXT,              -- standard | airstrip | private | business, when known
  departed_at  INTEGER,           -- ms; null when the flight's start wasn't seen
  arrival_at   INTEGER,           -- ms, from Torn's in-flight countdown; null when the flight wasn't seen
  seen_at      INTEGER NOT NULL,  -- ms, when the player opened the abroad shop after landing
  items_json   TEXT NOT NULL,     -- [[torn_item_id, qty, price], ...] as the shop showed them
  created_at   INTEGER NOT NULL
);
-- One index: per-user daily cap + "same landing already sent" check, both by user and time.
CREATE INDEX idx_trip_reports_user_time ON trip_reports (user_id, seen_at);
