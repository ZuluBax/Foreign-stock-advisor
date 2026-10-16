-- Discord bot: a daily request limit per player and "Remind me" DMs (owner decisions 2026-10-16).
--
-- WITHOUT ROWID + composite primary key = one b-tree per table, so each insert/update is billed as ONE
-- D1 row written instead of two (table + index). The account shares 100k written rows/day with the
-- feed recorder (DAILY_WRITE_BUDGET 60k), so the bot's writes must stay small.

-- Requests used per player per TCT day. user_hash = HMAC(API_KEY_PEPPER, Discord user id), so the raw
-- Discord id is never stored here. Rows from earlier days are deleted once a day (discord/reminders.ts).
CREATE TABLE discord_usage (
  user_hash TEXT    NOT NULL,
  day       TEXT    NOT NULL,  -- 'YYYY-MM-DD' in TCT (= UTC)
  count     INTEGER NOT NULL,
  PRIMARY KEY (user_hash, day)
) WITHOUT ROWID;

-- Pending "Remind me" DMs. The raw Discord id is needed to send the DM; the row is deleted as soon as
-- the DM is sent (or given up on), so nothing is kept about the player afterwards. One reminder per
-- player per shelf: pressing again just moves the time.
CREATE TABLE discord_reminders (
  discord_user_id TEXT    NOT NULL,
  country         TEXT    NOT NULL,
  torn_item_id    INTEGER NOT NULL,
  travel_method   TEXT    NOT NULL,  -- from the player's roles when they pressed the button
  travel_book     INTEGER NOT NULL,  -- 1 = has a travel book
  remind_at       INTEGER NOT NULL,  -- ms; the start of the player's leave window
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (discord_user_id, country, torn_item_id)
) WITHOUT ROWID;
