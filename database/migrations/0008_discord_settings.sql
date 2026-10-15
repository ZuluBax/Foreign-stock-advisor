-- Discord bot player settings (2026-10-15, docs/discord-plan.md). Keyed by the Discord user id only:
-- no Torn API key, nothing sensitive. /forget deletes the row.
CREATE TABLE discord_settings (
  discord_user_id TEXT PRIMARY KEY,              -- Discord snowflake, kept as text (bigger than JS safe ints)
  method          TEXT NOT NULL DEFAULT 'standard', -- standard | airstrip | private | business
  travel_book     INTEGER NOT NULL DEFAULT 0,    -- 1 = owns a travel book (faster flights)
  capacity        INTEGER,                       -- items carried per trip, null = not set
  fee             TEXT NOT NULL DEFAULT 'sale',  -- sale | anon | none (userscript FEE_OPTIONS)
  updated_at      INTEGER NOT NULL               -- ms
);
