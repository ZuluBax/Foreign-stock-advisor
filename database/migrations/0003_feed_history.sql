-- Raw history from public community feeds (YATA, Prometheus), recorded by the Worker cron.
-- Kept apart from stock_observations: this is research input, keyed by Torn item id so it can
-- hold items we haven't configured yet.

-- One row per value change. The previous value's last sighting is stored on the NEW row
-- (prev_last_seen_at), which pins restock timing without a write per minute per item.
CREATE TABLE feed_runs (
  id                 INTEGER PRIMARY KEY,
  provider           TEXT NOT NULL,
  country            TEXT NOT NULL,
  torn_item_id       INTEGER NOT NULL,
  qty                INTEGER NOT NULL CHECK (qty >= 0),
  price              INTEGER NOT NULL CHECK (price >= 0),
  first_seen_at      INTEGER NOT NULL,
  prev_last_seen_at  INTEGER            -- NULL for the first row of a shelf
);
CREATE INDEX idx_feed_runs_shelf_time ON feed_runs (country, torn_item_id, first_seen_at);

-- Current value per shelf, so each minute is one small read instead of a history scan.
CREATE TABLE feed_latest (
  provider               TEXT NOT NULL,
  country                TEXT NOT NULL,
  torn_item_id           INTEGER NOT NULL,
  qty                    INTEGER NOT NULL,
  price                  INTEGER NOT NULL,
  last_published_restock INTEGER,
  PRIMARY KEY (provider, country, torn_item_id)
);

-- Every item in a country report shares the report's time, so tracking the last report
-- per country tells us when each unchanged shelf was last seen.
CREATE TABLE feed_countries (
  provider        TEXT NOT NULL,
  country         TEXT NOT NULL,
  last_update_at  INTEGER NOT NULL,
  PRIMARY KEY (provider, country)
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
