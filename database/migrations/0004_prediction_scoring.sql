-- Live prediction scoring (spec §16) on the Workers Free plan.
-- Superseded by these, and unused: `predictions`, `prediction_results`, `model_statistics` from 0001
-- (they key items by config slug, but we now track every foreign item by Torn id).

-- Compact per-shelf history the live models run on, updated once per restock.
-- restocks_json: last 50 confirmed/probable restocks, oldest first: [[at_ms, empty_ms|null], ...]
CREATE TABLE shelf_stats (
  country        TEXT NOT NULL,
  torn_item_id   INTEGER NOT NULL,
  restocks_json  TEXT NOT NULL DEFAULT '[]',
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (country, torn_item_id)
);

-- Every prediction we logged, later filled in with what actually happened.
-- A prediction is logged when a shelf's empty spell starts being predictable and again whenever
-- the predicted time moves by 5+ minutes. It's scored against the restock that ends that spell.
CREATE TABLE prediction_log (
  id            INTEGER PRIMARY KEY,
  country       TEXT NOT NULL,
  torn_item_id  INTEGER NOT NULL,
  model         TEXT NOT NULL,
  made_at       INTEGER NOT NULL,
  empty_since   INTEGER NOT NULL,
  optimal_at    INTEGER NOT NULL,
  earliest_at   INTEGER NOT NULL,
  latest_at     INTEGER NOT NULL,
  sample_size   INTEGER NOT NULL,
  -- 'open' until the spell ends; 'scored' with actual_at/error_s; 'unverifiable' if the restock
  -- happened during a data gap (can't tell when, so it isn't counted for or against us).
  outcome       TEXT NOT NULL DEFAULT 'open' CHECK (outcome IN ('open', 'scored', 'unverifiable')),
  actual_at     INTEGER,
  error_s       INTEGER,  -- actual - optimal, seconds (negative = restock came early)
  resolved_at   INTEGER
);
-- One index only (each index costs an extra D1 row per write). id order == made_at order.
CREATE INDEX idx_predlog_shelf_open ON prediction_log (country, torn_item_id, outcome);
