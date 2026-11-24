-- "Max wait abroad" in the Discord bot (owner 2026-11-17): a Remind-me DM gives a fresh /restock answer
-- with the wait the player chose on the answer they pressed the button under. 0 = don't wait (old rows).
ALTER TABLE discord_reminders ADD COLUMN max_wait_min INTEGER NOT NULL DEFAULT 0;
