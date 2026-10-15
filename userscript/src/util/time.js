// Torn City Time (TCT) is UTC. All timestamps in this project are UTC epoch
// milliseconds; we only ever convert at display time, via Intl, never by
// hand-adding offsets (that is how DST bugs get in).

const tctFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const tctShortFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function assertValid(ms) {
  if (!Number.isFinite(ms)) throw new TypeError(`Invalid timestamp: ${ms}`);
}

/** "10:43:21" in Torn time. */
export function formatTct(ms) {
  assertValid(ms);
  return tctFormatter.format(new Date(ms));
}

/** "10:43" in Torn time. */
export function formatTctShort(ms) {
  assertValid(ms);
  return tctShortFormatter.format(new Date(ms));
}

const tctDateFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "8 Oct, 18:30" in Torn time (for dates that may not be today). */
export function formatTctDate(ms) {
  assertValid(ms);
  return tctDateFormatter.format(new Date(ms));
}

/** "7h 18m" / "45m" / "0m". Negative durations are clamped to 0. */
export function formatDuration(minutes) {
  if (!Number.isFinite(minutes)) throw new TypeError(`Invalid duration: ${minutes}`);
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** "3m ago" / "2h 5m ago" relative to now. */
export function formatAge(ms, now = Date.now()) {
  assertValid(ms);
  return `${formatDuration((now - ms) / 60000)} ago`;
}

// ---- The player's own clock, shown next to Torn time ----------------------------------------
// Worked out by Intl from the browser's time zone (DST-aware), never by adding hours by hand.

function localZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** "+1h" / "-4h" / "+5h30m" between the player's clock and TCT at that moment; null when they match. */
export function localOffsetLabel(ms, timeZone = localZone()) {
  assertValid(ms);
  let name;
  try {
    name = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value;
  } catch {
    return null; // an old browser without offset names: just show TCT
  }
  const m = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(name ?? '');
  if (!m || !m[1] || (Number(m[2]) === 0 && !Number(m[3] ?? 0))) return null;
  return `${m[1]}${Number(m[2])}h${m[3] && m[3] !== '00' ? `${m[3]}m` : ''}`;
}

const localShort = (ms, timeZone) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
const localDate = (ms, timeZone) => new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

/** "12:45 TCT · 13:45 your time (+1h)", or just "12:45 TCT" when the player's clock is on TCT. */
export function tctWithLocal(ms, timeZone = localZone()) {
  const off = localOffsetLabel(ms, timeZone);
  return `${formatTctShort(ms)} TCT${off ? ` · ${localShort(ms, timeZone)} your time (${off})` : ''}`;
}

/** "12:30 – 12:50 TCT · 13:30 – 13:50 your time (+1h)". */
export function tctRangeWithLocal(a, b, timeZone = localZone()) {
  const off = localOffsetLabel(a, timeZone);
  return `${formatTctShort(a)} – ${formatTctShort(b)} TCT${off ? ` · ${localShort(a, timeZone)} – ${localShort(b, timeZone)} your time (${off})` : ''}`;
}

/** "8 Oct, 18:30 TCT · 8 Oct, 19:30 your time (+1h)". */
export function tctDateWithLocal(ms, timeZone = localZone()) {
  const off = localOffsetLabel(ms, timeZone);
  return `${formatTctDate(ms)} TCT${off ? ` · ${localDate(ms, timeZone)} your time (${off})` : ''}`;
}
