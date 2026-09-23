-- Mirrors userscript/src/config/*.js. Flight minutes are standard class, one way.
INSERT INTO destinations (id, name, flag, flight_minutes) VALUES
  ('mex', 'Mexico',         '🇲🇽', 26),
  ('cay', 'Cayman Islands', '🇰🇾', 35),
  ('can', 'Canada',         '🇨🇦', 41),
  ('haw', 'Hawaii',         '🏝️', 134),
  ('uni', 'United Kingdom', '🇬🇧', 159),
  ('arg', 'Argentina',      '🇦🇷', 167),
  ('swi', 'Switzerland',    '🇨🇭', 175),
  ('jap', 'Japan',          '🇯🇵', 225),
  ('chi', 'China',          '🇨🇳', 242),
  ('uae', 'UAE',            '🇦🇪', 271),
  ('sou', 'South Africa',   '🇿🇦', 297);

INSERT INTO items (id, name, torn_item_id, category, prediction_enabled) VALUES
  ('xanax', 'Xanax', 206, 'drug', 1);

INSERT INTO item_destinations (item_id, destination_id) VALUES ('xanax', 'jap');
