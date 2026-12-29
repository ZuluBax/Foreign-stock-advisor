# Security policies (short form): Foreign Stock Advisor

Owner: the project owner. Reviewed: 2026-12-29. Next review: 2027-06-29.
Built to align with ISO 27001, SOC 2 and HIPAA controls. Not certified or audited.

## 1. Access control
- Every account (hosting, source control, domain, email, database, cloud) uses a unique login and multi-factor authentication where offered.
- Keys and roles get the least access they need. Admin and normal use are separate.
- Access is reviewed every 6 months and when anything changes. Unused accounts and keys are removed the same day. Record each review in `docs/evidence/`.
- Secrets live only in git-ignored env files or a secret store, never in code, chat, logs or screenshots.

## 2. Acceptable use
- Work devices have full-disk encryption, a screen lock, current OS updates and a password manager.
- No real personal, health or customer data in test data, prompts to outside AI services, or screenshots.

## 3. Change management
- Changes go through version control. Tests, lint and type checks pass before release.
- No edits straight on production. Every deploy has a way back (previous version or backup).
- Security-relevant changes get a dated note in `docs/SECURITY.md`.

## 4. Backup, retention and deletion
- Backups are automatic, encrypted where they hold sensitive data, and kept somewhere other than the system they protect.
- A restore is tested and dated at least every 6 months (`docs/evidence/`).
- Each kind of data has a stated retention period. A user's data can be exported and deleted on request, including from backups within the stated backup window.

## 5. Vulnerability management
- Dependencies are audited at every release and at least monthly for live projects. Critical and high findings are fixed within 7 days, medium within 30.
- OS and runtime security updates are applied within 30 days (7 for critical).

## 6. Incident response
1. **Detect:** alerts, logs or a report. Note the time.
2. **Contain:** disable the affected account, key or feature; rotate any exposed secret at the provider.
3. **Assess:** what data, whose, since when.
4. **Tell:** affected users without undue delay. Personal data breach: report to the ICO within 72 hours of becoming aware (UK GDPR). If health data (PHI) was involved: notify affected people and the US regulator within 60 days (HIPAA).
5. **Fix and verify:** root cause, regression test, dated note in `docs/evidence/`.
6. **Learn:** update the risk register and these policies.

## 7. Business continuity
- Recovery steps are in `docs/deployment.md`. Target: service back within 24 hours, no more than 24 hours of data lost, unless the project states otherwise.

## 8. Vendors
- Each third party is listed with the data it receives, where it is stored, whether it holds a current SOC 2 report or ISO 27001 certificate (checked on the vendor's own trust page, dated), and whether a data-processing agreement or BAA is in place. No PHI goes to a vendor without a signed BAA.

## Project specifics
- **Data held:** Torn player ID, a keyed hash of the API key (never the key), session hashes, trip reports and sightings (28 days), Discord request counts and reminders. No health data, so HIPAA does not apply; no payments. Retention is automatic (`worker/src/collector/retention.ts`) and listed in `docs/PRIVACY.md`.
- **Deletion on request:** by Torn player ID, done by the owner; inactive players are removed automatically after 30 days.
- **Backups:** the live data is in Cloudflare D1. The code is in GitHub. See Open items in `docs/SECURITY.md` for D1 export and restore testing.
- **Vendors:** Cloudflare (Workers, D1), Discord, Torn API, GitHub, Greasy Fork. No vendor holds PHI.
