// Friendly, Torn-flavoured error lines (owner request 2026-09-26: "give a funny style to the 404 error").
// The joke is the headline; the real reason stays underneath in small print, so a player who reports a
// problem can still quote what actually went wrong.

import { h } from './dom.js';

/** { headline, detail } for a failed request. `what` says what we were doing, e.g. "Couldn't load stock". */
export function oops(err, what) {
  const status = err?.status;
  const detail = `${what}: ${err?.message ?? String(err)}${status ? ` (error ${status})` : ''}`;
  let headline;
  if (status === 404) headline = '✈️ 404 — this page flew to Mexico and forgot to come back.';
  else if (status === 429) headline = '🥵 Too many clicks — even a Xanax run needs a breather. Try again in a minute.';
  else if (status === 401 || status === 403) headline = '🛂 Passport control says no — sign in again under ⚙ → Account.';
  else if (status >= 500) headline = '🏥 Our server got mugged abroad and is in hospital. It should be back soon.';
  else if (!status) headline = '📡 Lost signal somewhere over the ocean. Check your connection — we\'ll keep trying.';
  else headline = '🙈 Something tripped over a plushie.';
  return { headline, detail };
}

/** The panel's error box: a plain string (old messages) or an oops() result. */
export function oopsBox(e) {
  if (!e) return null;
  if (typeof e === 'string') return h('div', { class: 'status unknown', role: 'alert' }, e);
  return h('div', { class: 'status unknown oops', role: 'alert' }, h('div', {}, e.headline), h('div', { class: 'small' }, e.detail));
}
