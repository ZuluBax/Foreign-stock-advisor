// Torn PDA (the Torn phone app) support. Checked against PDA's own docs and code, 2026-09-26:
// github.com/Manuito83/torn-pda/blob/master/userscripts/README.md — PDA replaces the exact string below
// with the player's API key before the script runs. Outside PDA it stays as written, which is not a key.
// PDA's GM_* stand-ins (GMforPDA.user.js) keep GM_setValue data in torn.com's localStorage, which any other
// script the player installs can read, and turn GM_notification into a confirm() box.

const PDA_KEY = '###PDA-APIKEY###';

/** The player's key when running in Torn PDA, else null. */
export function pdaKey(raw = PDA_KEY) {
  const k = String(raw ?? '').trim();
  return /^[A-Za-z0-9]{16}$/.test(k) ? k : null;
}

/** Running inside Torn PDA's web view (its bridge object is there even if the key isn't shared). */
export function inPda(w = globalThis.window) {
  return Boolean(w?.flutter_inappwebview) || pdaKey() !== null;
}
