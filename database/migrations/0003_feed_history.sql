-- Raw history from public community feeds (YATA, Prometheus), recorded by the Worker cron.
-- Kept apart from stock_observations: this is research input, keyed by Torn item id so it can
-- hold items we haven't configured yet.

-- One row per recorded sighting.
--   kind = 'change'   : the shelf changed (lean mode: only empty<->stocked; full mode: any qty/price change).
--                       prev_last_seen_at = when the PREVIOUS value was last seen, which pins
--                       restock timing without writing a row every minute.
--   kind = 'snapshot' : periodic full picture of every shelf (lean mode, every 30 min) for price
--                       and sell-rate history.
CREATE TABLE feed_runs (
  id                 INTEGER PRIMARY KEY,
  provider           TEXT NOT NULL,
  country            TEXT NOT NULL,
  torn_item_id       INTEGER NOT NULL,
  qty                INTEGER NOT NULL CHECK (qty >= 0),
  price              INTEGER NOT NULL CHECK (price >= 0),
  first_seen_at      INTEGER NOT NULL,
  prev_last_seen_at  INTEGER,
  kind               TEXT NOT NULL DEFAULT 'change' CHECK (kind IN ('change', 'snapshot'))
);
CREATE INDEX idx_feed_runs_shelf_time ON feed_runs (country, torn_item_id, first_seen_at);

-- The recorder's memory between cron runs: last report time per country, last value per shelf,
-- last published prediction per shelf, and today's write count for the safety cap.
-- One JSON row per provider = one write per minute, instead of one per shelf.
CREATE TABLE collector_state (
  provider    TEXT PRIMARY KEY,
  state_json  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- Third-party restock predictions as published, so they can be graded fairly later.
CREATE TABLE published_predictions (
  id            INTEGER PRIMARY KEY,
  source        TEXT NOT NULL,
  country       TEXT NOT NULL,
  torn_item_id  INTEGER NOT NULL,
  as_of         INTEGER NOT NULL,
  predicted_at  INTEGER NOT NULL
);
CREATE INDEX idx_published_shelf_time ON published_predictions (country, torn_item_id, as_of);

-- Real feed data (2026-09-23) shows Xanax is sold in Canada, UK, Japan and South Africa.
INSERT OR IGNORE INTO item_destinations (item_id, destination_id) VALUES
  ('xanax', 'can'), ('xanax', 'uni'), ('xanax', 'sou');
