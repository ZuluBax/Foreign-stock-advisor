-- Torn changed travel times in June 2026 (ahead of "Travel 2.0"). Standard one-way minutes as the
-- Travel Agency showed them on 2026-09-23; Airstrip = 0.7 x these (checked for all 11).
-- Keep in sync with userscript/src/config/destinations.js.
UPDATE destinations SET flight_minutes = 24  WHERE id = 'mex';
UPDATE destinations SET flight_minutes = 33  WHERE id = 'cay';
UPDATE destinations SET flight_minutes = 39  WHERE id = 'can';
UPDATE destinations SET flight_minutes = 127 WHERE id = 'haw';
UPDATE destinations SET flight_minutes = 151 WHERE id = 'uni';
UPDATE destinations SET flight_minutes = 158 WHERE id = 'arg';
UPDATE destinations SET flight_minutes = 166 WHERE id = 'swi';
UPDATE destinations SET flight_minutes = 213 WHERE id = 'jap';
UPDATE destinations SET flight_minutes = 229 WHERE id = 'chi';
UPDATE destinations SET flight_minutes = 257 WHERE id = 'uae';
UPDATE destinations SET flight_minutes = 282 WHERE id = 'sou';
