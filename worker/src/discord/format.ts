// Text helpers for Discord replies.
//
// Times: TCT (= UTC, what Torn players think in) plus Discord timestamps, which every reader sees in
// their OWN time zone and as a live countdown: no time-zone setting needed (owner, 2026-10-15).
// https://discord.com/developers/docs/reference#message-formatting-timestamp-styles

/** "16:57" in TCT. */
export function tct(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

const unix = (ms: number) => Math.round(ms / 1000);

/** "**16:57 TCT** (your time 17:57, in 2 hours)" — the local part is filled in by Discord. */
export const when = (ms: number) => `**${tct(ms)} TCT** (<t:${unix(ms)}:t>, <t:${unix(ms)}:R>)`;

export const duration = (minutes: number) => {
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  return h > 0 ? `${h}h ${total % 60}m` : `${total % 60}m`;
};

export const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
export const signedMoney = (n: number) => (n > 0 ? `+${money(n)}` : money(n));
export const qty = (n: number) => n.toLocaleString('en-US');
export const pct = (x: number) => `${Math.round(x * 100)}%`;

export const DISCLAIMER = '-# Beta: estimates can be wrong. Cash on you abroad can be mugged: only carry what you need.';

/** Discord rejects messages over 2000 characters. */
export function clip(text: string, max = 2000): string {
  return text.length <= max ? text : `${text.slice(0, max - 2)}…`;
}
