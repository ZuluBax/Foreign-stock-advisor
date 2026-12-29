# 2026-12-29: framework baseline (ISO 27001 / SOC 2 / HIPAA alignment)

Done by Claude Code for the owner. First pass; nothing was backdated.

## Checked
- `npm audit` and `npm audit --omit=dev`: 0 vulnerabilities.
- Read the existing security table, retention code references and `docs/PRIVACY.md`: retention periods match what the policy states.

## Changed
- Added `docs/SECURITY_POLICIES.md` and the framework-alignment section in `docs/SECURITY.md`. No code changed, nothing deployed.

## Not verified
- MFA, device encryption, D1 Time Travel setting, vendor SOC 2 / ISO status (need the owner or the Cloudflare dashboard).
- Test suites were not re-run today (no code changed; last run 2026-12-07).
