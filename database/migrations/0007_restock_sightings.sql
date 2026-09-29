-- Restock sightings sent by players' userscripts (owner decision 2026-09-29): a shelf going from 0 to in
-- stock on the abroad shop page the player has open. Torn updates that page live, so it brackets the
-- restock far tighter than the feed does (the feed is ~1 min behind and only says "somewhere between two
-- reports"). Sent under the same "Share trip reports" switch; deleted after 28 days like trip_reports.
-- Trust (owner): a sighting only corrects a restock time when the feed saw that same restock too
-- (worker/src/collector/sightings.ts). Others are kept for review — they may be restocks the feed missed.
CREATE TABLE restock_sightings (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  country       TEXT NOT NULL,
  torn_item_id  INTEGER NOT NULL,
  empty_at      INTEGER NOT NULL,  -- ms, the last time the page showed 0
  stocked_at    INTEGER NOT NULL,  -- ms, the first time the page showed stock
  qty           INTEGER NOT NULL,  -- stock shown at stocked_at
  used          INTEGER NOT NULL DEFAULT 0,  -- 1 = it corrected a recorded restock time
  created_at    INTEGER NOT NULL
);
-- The recorder reads the last few minutes of sightings when a shelf restocks (by time); the route
-- checks each player's daily cap and duplicates (by user and time).
CREATE INDEX idx_sightings_time ON restock_sightings (stocked_at);
CREATE INDEX idx_sightings_user_time ON restock_sightings (user_id, created_at);
