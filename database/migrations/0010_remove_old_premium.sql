-- Owner decision 2026-12-09 (legal-and-accessible check): Premium was removed in v0.26.0 (2026-10-07), so the
-- old subscription rows (Torn IDs + payment references) and the Xanax payment watcher's saved state have no
-- purpose left. Delete them rather than keep personal data we don't need. Git history has the old code.
DROP TABLE IF EXISTS subscriptions;
DELETE FROM collector_state WHERE provider = 'payments';
