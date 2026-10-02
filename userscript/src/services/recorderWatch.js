// "Is the recorder still running?" — for admins only. The server's own health check runs inside
// the recorder's cron, so when the cron stops nothing notices (2026-09-24: 55 min, no alert).
// This checks from the outside: every Torn tab the admin has open, one tab per minute (shared lock),
// using the stock list the panel already fetches (so no extra server reads beyond one per minute).

import { formatTctShort } from '../util/time.js';

export const RECORDER_LATE_MS = 5 * 60_000; // runs every minute; 5 missed runs is not a blip
const STATE_KEY = 'tfsfa.recorderWatch.v1';
const LOCK_KEY = 'tfsfa.recorderWatch.lock.v1';
export const WATCH_EVERY_MS = 60_000;
const DEPLOY_FIX = 'in the worker folder run "npx wrangler triggers deploy"';

/** Minutes since the recorder last saved, when that is too long; null when it's fine or unknown. */
export function recorderLateMinutes(lastRunAt, now) {
  if (!Number.isFinite(lastRunAt)) return null;
  return now - lastRunAt > RECORDER_LATE_MS ? Math.round((now - lastRunAt) / 60_000) : null;
}

/**
 * Title and advice for a late recorder. "Nothing saved" has two causes with different fixes: the
 * cron stopped (2026-09-24, fixed by a triggers deploy) or YATA is failing (2026-10-02 and most
 * nights ~03:00 UTC: just wait). The server only knows the second while it's happening, so if the
 * cron stops during a YATA outage the YATA wording stays — hence the "still down after an hour" hint.
 */
export function recorderDownMessage(late, feedFailingSince) {
  if (Number.isFinite(feedFailingSince)) {
    return {
      title: '⚠️ YATA feed not answering',
      text: `No new stock for ${late} min: YATA has been failing since ${formatTctShort(feedFailingSince)} TCT. Nothing to do, it usually comes back by itself. Still down after an hour? ${DEPLOY_FIX}.`,
    };
  }
  return { title: '⚠️ Stock recorder stopped', text: `Last recorded ${late} min ago. Fix: ${DEPLOY_FIX}.` };
}

/**
 * @param {object} deps
 * @param {{ recorderLastRunAt(): Promise<number|null>, recorderFeedFailingSince?(): Promise<number|null> }} deps.stock
 * @param {{ getUser(): any }} deps.prefs
 * @param {{ get(k, d): any, set(k, v): void }} deps.storage  GM storage (shared by all tabs)
 * @param {(title: string, text: string) => void} deps.notify
 */
export function createRecorderWatch({ stock, prefs, storage, notify, now = () => Date.now(), tabId = Math.random().toString(36).slice(2) }) {
  function takeLock() {
    const lock = storage.get(LOCK_KEY, null);
    if (lock && lock.tab !== tabId && now() - lock.at < WATCH_EVERY_MS - 5_000) return false;
    storage.set(LOCK_KEY, { tab: tabId, at: now() });
    return true;
  }

  async function check() {
    if (!prefs.getUser()?.isAdmin || !takeLock()) return;
    let last;
    let feedFailingSince = null;
    try {
      last = await stock.recorderLastRunAt();
      feedFailingSince = (await stock.recorderFeedFailingSince?.()) ?? null;
    } catch {
      return; // can't reach our server: that's a different problem, and the panel shows it
    }
    const late = recorderLateMinutes(last, now());
    const st = storage.get(STATE_KEY, null) ?? {};
    if (late !== null && !st.alerted) {
      // Once per outage: the outage is identified by the last save we saw before it stopped.
      storage.set(STATE_KEY, { alerted: true, since: last });
      const { title, text } = recorderDownMessage(late, feedFailingSince);
      notify(title, text);
    } else if (late === null && st.alerted && Number.isFinite(last)) {
      storage.set(STATE_KEY, {});
      notify('✅ Stock recorder running again', `Gap: about ${Math.round((last - st.since) / 60_000)} min of stock history missing.`);
    }
  }

  return { check };
}
