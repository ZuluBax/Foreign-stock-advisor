-- All timestamps are UTC epoch milliseconds (INTEGER). Convert only at display time.

CREATE TABLE destinations (
  id              TEXT PRIMARY KEY,           -- short code, e.g. 'jap'
  name            TEXT NOT NULL,
  flag            TEXT NOT NULL,
  flight_minutes  INTEGER NOT NULL CHECK (flight_minutes > 0),  -- one-way, standard class
  active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE items (
  id                  TEXT PRIMARY KEY,       -- slug, e.g. 'xanax'
  name                TEXT NOT NULL,
  torn_item_id        INTEGER NOT NULL UNIQUE,
  category            TEXT NOT NULL CHECK (category IN ('drug','flower','plushie','other')),
  prediction_enabled  INTEGER NOT NULL DEFAULT 0,
  active              INTEGER NOT NULL DEFAULT 1
);

-- Normalised "supported_countries" from the spec.
CREATE TABLE item_destinations (
  item_id         TEXT NOT NULL REFERENCES items(id),
  destination_id  TEXT NOT NULL REFERENCES destinations(id),
  PRIMARY KEY (item_id, destination_id)
);

CREATE TABLE users (
  id                          INTEGER PRIMARY KEY,
  torn_user_id                INTEGER NOT NULL UNIQUE,
  created_at                  INTEGER NOT NULL,
  last_seen_at                INTEGER NOT NULL,
  last_prediction_request_at  INTEGER
);

-- Torn API keys, stored only as HMAC-SHA256(pepper, key). Never plaintext.
CREATE TABLE api_keys (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  key_hash      TEXT NOT NULL UNIQUE,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER NOT NULL,
  revoked_at    INTEGER
);

-- Our own session tokens issued after a Torn key is validated. SHA-256 of the token only.
CREATE TABLE sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  last_used_at  INTEGER NOT NULL
);

-- Premium status is DERIVED from here (an unexpired active row), not stored on users,
-- so it can't drift out of sync.
CREATE TABLE subscriptions (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  torn_user_id  INTEGER NOT NULL,
  plan          TEXT NOT NULL DEFAULT 'premium',
  status        TEXT NOT NULL CHECK (status IN ('active','cancelled','refunded')),
  started_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  provider      TEXT NOT NULL,                -- 'manual_admin', 'promo', 'torn_items', ...
  reference     TEXT,                         -- provider-specific id, e.g. Torn event/log id
  created_at    INTEGER NOT NULL,
  UNIQUE (provider, reference)                -- one payment can't be credited twice
);

CREATE TABLE stock_observations (
  id               INTEGER PRIMARY KEY,
  destination_id   TEXT NOT NULL REFERENCES destinations(id),
  item_id          TEXT NOT NULL REFERENCES items(id),
  stock            INTEGER NOT NULL CHECK (stock >= 0),
  price            INTEGER NOT NULL CHECK (price >= 0),
  observed_at      INTEGER NOT NULL,
  source           TEXT NOT NULL CHECK (source IN ('api','third_party','userscript')),
  observer_user_id INTEGER REFERENCES users(id),
  confidence       TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
  received_at      INTEGER NOT NULL
);

CREATE TABLE restock_events (
  id                     INTEGER PRIMARY KEY,
  destination_id         TEXT NOT NULL REFERENCES destinations(id),
  item_id                TEXT NOT NULL REFERENCES items(id),
  restock_time           INTEGER NOT NULL,     -- first observation with stock > 0
  last_empty_at          INTEGER NOT NULL,     -- last observation with stock = 0 before it
  status                 TEXT NOT NULL CHECK (status IN ('CONFIRMED','PROBABLE','UNCONFIRMED')),
  before_observation_id  INTEGER REFERENCES stock_observations(id),
  after_observation_id   INTEGER REFERENCES stock_observations(id),
  detected_at            INTEGER NOT NULL
);

CREATE TABLE predictions (
  id                INTEGER PRIMARY KEY,
  destination_id    TEXT NOT NULL REFERENCES destinations(id),
  item_id           TEXT NOT NULL REFERENCES items(id),
  prediction_time   INTEGER NOT NULL,          -- when the prediction was made
  earliest_at       INTEGER NOT NULL,
  optimal_at        INTEGER NOT NULL,
  latest_at         INTEGER NOT NULL,
  model_version     TEXT NOT NULL,
  confidence_label  TEXT NOT NULL CHECK (confidence_label IN ('HIGH','MEDIUM','LOW')),
  inputs_json       TEXT,
  CHECK (earliest_at <= optimal_at AND optimal_at <= latest_at)
);

CREATE TABLE prediction_results (
  prediction_id      INTEGER PRIMARY KEY REFERENCES predictions(id),
  restock_event_id   INTEGER REFERENCES restock_events(id),
  actual_restock_at  INTEGER NOT NULL,
  error_seconds      INTEGER NOT NULL,         -- actual - optimal (signed)
  evaluated_at       INTEGER NOT NULL
);

CREATE TABLE model_statistics (
  destination_id      TEXT NOT NULL,
  item_id             TEXT NOT NULL,
  model_version       TEXT NOT NULL,
  predictions_tested  INTEGER NOT NULL,
  within_2m           REAL,
  within_5m           REAL,
  within_10m          REAL,
  within_15m          REAL,
  mean_abs_error_s    REAL,
  median_abs_error_s  REAL,
  computed_at         INTEGER NOT NULL,
  PRIMARY KEY (destination_id, item_id, model_version)
);

-- Daily roll-up rather than one row per request, to keep D1 small.
CREATE TABLE api_usage (
  day      TEXT NOT NULL,                      -- 'YYYY-MM-DD' UTC
  user_id  INTEGER NOT NULL DEFAULT 0,         -- 0 = anonymous
  route    TEXT NOT NULL,
  count    INTEGER NOT NULL DEFAULT 0,
  errors   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, route)
);

CREATE TABLE system_events (
  id            INTEGER PRIMARY KEY,
  level         TEXT NOT NULL CHECK (level IN ('info','warn','error')),
  kind          TEXT NOT NULL,
  message       TEXT NOT NULL,
  context_json  TEXT,
  created_at    INTEGER NOT NULL
);

CREATE INDEX idx_obs_dest_item_time      ON stock_observations (destination_id, item_id, observed_at);
CREATE INDEX idx_restock_dest_item_time  ON restock_events (destination_id, item_id, restock_time);
CREATE INDEX idx_pred_dest_item_time     ON predictions (destination_id, item_id, prediction_time);
CREATE INDEX idx_subs_torn_user_expires  ON subscriptions (torn_user_id, expires_at);
CREATE INDEX idx_sessions_user           ON sessions (user_id);
CREATE INDEX idx_api_keys_user           ON api_keys (user_id);
CREATE INDEX idx_system_events_time      ON system_events (created_at);
-- users.torn_user_id is indexed by its UNIQUE constraint.
