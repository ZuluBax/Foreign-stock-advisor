import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleDiscordInteraction } from '../src/discord/interactions';
import { resetDiscordCache } from '../src/discord/data';
import { resetPredictionsCache } from '../src/routes/predictions';
import { restockReply } from '../src/discord/answers';
import { countUse, dayKey, deleteOldUsage, isUnlimited, leftNote, nextResetAt, usedToday } from '../src/discord/usage';
import { MAX_ACTIVE, canRemind, parseRemindId, remindButton, saveReminder, sendDueReminders } from '../src/discord/reminders';
import type { DmResult } from '../src/discord/rest';
import { seedJapan, signedRequest } from './discord-helpers';

const MIN = 60_000;
const NOW = Date.now();
const business = { method: 'business', travelBook: false, methodChosen: true };
// 111 = Verified, 204 = Business (vitest.config.ts).
const member = (id = '42', extra: Record<string, unknown> = {}) => ({ roles: ['111', '204'], user: { id }, ...extra });
const run = async (payload: unknown, overrides: Record<string, unknown> = {}) =>
  (await (await handleDiscordInteraction(await signedRequest(payload), { ...env, ...overrides } as any)).json<any>());
const cmd = (name: string, options: unknown[] = [], m = member()) => ({ type: 2, data: { name, options }, member: m });
const stockJapan = (m = member()) => cmd('stock', [{ name: 'country', value: 'jap' }], m);
const restockXanax = (m = member()) => cmd('restock', [{ name: 'country', value: 'jap' }, { name: 'item', value: '206' }], m);
const useUp = async (id: string, n: number) => {
  for (let i = 0; i < n; i++) await countUse(env, id);
};

beforeEach(() => {
  resetDiscordCache();
  resetPredictionsCache();
});

describe('daily limit: counting', () => {
  it('days are TCT (UTC) dates and reset at the next UTC midnight', () => {
    const t = Date.UTC(2026, 9, 16, 23, 59);
    expect(dayKey(t)).toBe('2026-10-16');
    expect(nextResetAt(t)).toBe(Date.UTC(2026, 9, 17));
  });

  it('counts per player and per day, without storing the Discord id', async () => {
    expect(await usedToday(env, '42')).toBe(0);
    expect(await countUse(env, '42')).toBe(1);
    expect(await countUse(env, '42')).toBe(2);
    expect(await usedToday(env, '7')).toBe(0);
    const rows = await env.DB.prepare('SELECT user_hash FROM discord_usage').all<{ user_hash: string }>();
    expect(rows.results.every((r) => !r.user_hash.includes('42'))).toBe(true);
  });

  it('old days are deleted, today is kept', async () => {
    await countUse(env, '42', NOW - 86_400_000);
    await countUse(env, '42', NOW);
    expect(await deleteOldUsage(env, NOW)).toBe(1);
    expect(await usedToday(env, '42', NOW)).toBe(1);
  });

  it('admins and unlimited roles have no limit; bad permission strings are ignored', () => {
    expect(isUnlimited(env, { permissions: '8' })).toBe(true);
    expect(isUnlimited(env, { permissions: '2147483648' })).toBe(false);
    expect(isUnlimited(env, { permissions: 'nope' })).toBe(false);
    expect(isUnlimited({ ...env, DISCORD_UNLIMITED_ROLE_IDS: '300, 301' } as any, { roles: ['301'] })).toBe(true);
    expect(isUnlimited({ ...env, DISCORD_UNLIMITED_ROLE_IDS: '' } as any, { roles: [''] })).toBe(false);
  });

  it('warns only when few requests are left', () => {
    expect(leftNote(10, 20)).toBeNull();
    expect(leftNote(17, 20)).toBe('-# 3 of 20 requests left today.');
    expect(leftNote(25, 20)).toBe('-# 0 of 20 requests left today.');
  });
});

describe('daily limit: commands', () => {
  it('a successful counted command uses one request', async () => {
    await seedJapan(NOW);
    const d = (await run(stockJapan())).data;
    expect(d.content).toContain('**Japan**');
    expect(await usedToday(env, '42')).toBe(1);
  });

  it('a failed command (no data) does not use a request', async () => {
    const d = (await run(stockJapan())).data;
    expect(d.content).toContain('unavailable right now');
    expect(await usedToday(env, '42')).toBe(0);
  });

  it('says how many are left near the limit', async () => {
    await seedJapan(NOW);
    await useUp('42', 17);
    expect((await run(stockJapan())).data.content).toContain('2 of 20 requests left today.');
  });

  it('refuses at the limit, privately, with the reset time', async () => {
    await seedJapan(NOW);
    await useUp('42', 20);
    const d = (await run(stockJapan())).data;
    expect(d.flags).toBe(64);
    expect(d.content).toContain('used all **20**');
    expect(d.content).toContain('00:00 TCT');
    expect(await usedToday(env, '42')).toBe(20); // refusals don't write
  });

  it('/me and /accuracy stay free at the limit', async () => {
    await useUp('42', 20);
    expect((await run(cmd('me'))).data.content).toContain('Travel:');
    expect((await run(cmd('accuracy'))).data.content).not.toContain('used all');
  });

  it('the limit comes from DISCORD_DAILY_LIMIT', async () => {
    await seedJapan(NOW);
    await useUp('42', 2);
    expect((await run(stockJapan(), { DISCORD_DAILY_LIMIT: '2' })).data.content).toContain('used all **2**');
  });

  it('admins are never limited and are not counted', async () => {
    await seedJapan(NOW);
    await useUp('42', 20);
    expect((await run(stockJapan(member('42', { permissions: '8' })))).data.content).toContain('**Japan**');
    expect(await usedToday(env, '42')).toBe(20);
  });
});

describe('Remind me: the button', () => {
  it('reads only valid remind buttons', () => {
    const at = Math.round((NOW + 30 * MIN) / 1000) * 1000;
    const id = remindButton('jap', 206, at)[0]!.components[0]!.custom_id;
    expect(parseRemindId(id)).toEqual({ country: 'jap', itemId: 206, remindAt: at, maxWaitMin: 0 });
    for (const bad of [undefined, '', 'remind:zzz:206:1', 'remind:jap:x:1', 'remind:jap:206', 'other:jap:206:1', 'remind:jap:-1:1']) {
      expect(parseRemindId(bad)).toBeNull();
    }
  });

  it('offered only from 2 min to 24 h ahead', () => {
    expect(canRemind(null, NOW)).toBe(false);
    expect(canRemind(NOW + MIN, NOW)).toBe(false);
    expect(canRemind(NOW + 30 * MIN, NOW)).toBe(true);
    expect(canRemind(NOW + 25 * 60 * MIN, NOW)).toBe(false);
  });

  it('a "Leave at" answer has a reminder time at the start of the leave window', async () => {
    await seedJapan(NOW);
    const r = await restockReply(env, business, 'jap', '206', NOW);
    expect(r.text).toContain('Leave at');
    expect(r.itemId).toBe(206);
    expect(r.remindAt).toBeGreaterThan(NOW);
  });

  it('an in-stock answer has no reminder', async () => {
    await seedJapan(NOW);
    expect((await restockReply(env, business, 'jap', '8', NOW)).remindAt).toBeNull();
  });

  it('/restock shows the button only when the bot token is set', async () => {
    await seedJapan(NOW);
    expect((await run(restockXanax())).data.components).toBeUndefined();
    const d = (await run(restockXanax(), { DISCORD_BOT_TOKEN: 't' })).data;
    expect(d.components[0].components[0]).toMatchObject({ label: 'Remind me', disabled: false });
  });
});

describe('Remind me: pressing it', () => {
  const press = (remindAt: number, m = member()) => ({
    type: 3,
    data: { custom_id: remindButton('jap', 206, remindAt)[0]!.components[0]!.custom_id },
    member: m,
    message: { content: '🇯🇵 **Xanax** · Japan' },
  });
  const on = { DISCORD_BOT_TOKEN: 't' };
  const reminders = async () => (await env.DB.prepare('SELECT * FROM discord_reminders').all<any>()).results;

  it('saves the reminder with the travel from roles and turns the button into "Reminder set"', async () => {
    const res = await run(press(NOW + 30 * MIN), on);
    expect(res.type).toBe(7);
    expect(res.data.content).toContain('🇯🇵 **Xanax** · Japan');
    expect(res.data.content).toContain('Reminder set.');
    expect(res.data.components[0].components[0]).toMatchObject({ label: 'Reminder set', disabled: true });
    expect(await reminders()).toMatchObject([{ discord_user_id: '42', country: 'jap', torn_item_id: 206, travel_method: 'business', travel_book: 0 }]);
    expect(await usedToday(env, '42')).toBe(1);
  });

  it('pressing again for the same shelf moves the time instead of adding one', async () => {
    await run(press(NOW + 30 * MIN), on);
    await run(press(NOW + 40 * MIN), on);
    const rows = await reminders();
    expect(rows).toHaveLength(1);
    expect(rows[0].remind_at).toBe(Math.round((NOW + 40 * MIN) / 1000) * 1000);
  });

  it(`at most ${MAX_ACTIVE} waiting per player`, async () => {
    for (const item of [1, 2, 3]) await saveReminder(env, '42', business, { country: 'jap', itemId: item, remindAt: NOW + 30 * MIN });
    const d = (await run(press(NOW + 30 * MIN), on)).data;
    expect(d.content).toContain(`already have **${MAX_ACTIVE}**`);
    expect(await reminders()).toHaveLength(3);
  });

  it('a stale button (leave time passed) asks for a fresh /restock', async () => {
    const d = (await run(press(NOW - MIN), on)).data;
    expect(d.content).toContain('already past');
    expect(await reminders()).toHaveLength(0);
  });

  it('respects the daily limit', async () => {
    await useUp('42', 20);
    expect((await run(press(NOW + 30 * MIN), on)).data.content).toContain('used all');
    expect(await reminders()).toHaveLength(0);
  });

  it('switched off without the bot token', async () => {
    expect((await run(press(NOW + 30 * MIN))).data.content).toContain('switched off');
  });

  it('unverified members are turned away', async () => {
    const d = (await run(press(NOW + 30 * MIN, { roles: ['204'], user: { id: '42' } }), on)).data;
    expect(d.content).toContain('Verify with the YATA bot');
  });
});

describe('Remind me: sending', () => {
  const fakeSend = (outcomes: DmResult[]) => {
    const sent: { to: string; content: string }[] = [];
    const send = async (to: string, content: string) => {
      sent.push({ to, content });
      return outcomes.shift() ?? 'sent';
    };
    return { send, sent };
  };
  const due = (id: string, item: number, at: number) => saveReminder(env, id, business, { country: 'jap', itemId: item, remindAt: at });
  const left = async () => (await env.DB.prepare('SELECT discord_user_id FROM discord_reminders').all()).results.length;

  it('DMs a fresh answer when the leave window starts, then deletes the reminder', async () => {
    await seedJapan(NOW);
    await due('42', 8, NOW - MIN); // Axe: in stock now, so the fresh answer has no later leave time
    await due('43', 206, NOW + 30 * MIN); // not due yet
    const { send, sent } = fakeSend([]);
    const stats = await sendDueReminders(env, send, NOW);
    expect(stats.sent).toBe(1);
    expect(sent[0]!.to).toBe('42');
    expect(sent[0]!.content).toContain('Reminder: your 🇯🇵 Japan trip');
    expect(sent[0]!.content).toContain('**Axe**');
    expect(await left()).toBe(1);
  });

  it('the restock moved later: the reminder moves too, no early DM', async () => {
    await seedJapan(NOW);
    await due('42', 206, NOW - MIN); // fresh plan for Business still says "Leave at" ~27 min from now
    const { send, sent } = fakeSend([]);
    const stats = await sendDueReminders(env, send, NOW);
    expect(stats).toMatchObject({ moved: 1, sent: 0 });
    expect(sent).toHaveLength(0);
    const row = await env.DB.prepare('SELECT remind_at FROM discord_reminders').first<{ remind_at: number }>();
    expect(row!.remind_at).toBeGreaterThan(NOW);
  });

  it('a player with DMs off is dropped, not retried', async () => {
    await due('42', 206, NOW - MIN);
    const stats = await sendDueReminders(env, fakeSend(['blocked']).send, NOW);
    expect(stats.blocked).toBe(1);
    expect(await left()).toBe(0);
  });

  it('a rate limit keeps the reminder and stops this run', async () => {
    await due('42', 206, NOW - 2 * MIN);
    await due('43', 206, NOW - MIN);
    const { send, sent } = fakeSend(['retry']);
    const stats = await sendDueReminders(env, send, NOW);
    expect(stats.retry).toBe(1);
    expect(sent).toHaveLength(1);
    expect(await left()).toBe(2);
  });

  it('a network error counts as retry', async () => {
    await due('42', 206, NOW - MIN);
    const stats = await sendDueReminders(env, async () => { throw new Error('offline'); }, NOW);
    expect(stats.retry).toBe(1);
    expect(await left()).toBe(1);
  });

  it('reminders over 15 min late are dropped without a DM', async () => {
    await due('42', 206, NOW - 20 * MIN);
    const { send, sent } = fakeSend([]);
    expect((await sendDueReminders(env, send, NOW)).expired).toBe(1);
    expect(sent).toHaveLength(0);
  });

  it('when stock data is down, the DM still goes with the planned time', async () => {
    await due('42', 206, NOW - MIN);
    const { send, sent } = fakeSend([]);
    await sendDueReminders(env, send, NOW);
    expect(sent[0]!.content).toMatch(/Reminder: your 🇯🇵 Japan trip[\s\S]*(couldn't refresh|unavailable|No data|doesn't sell)/);
  });

  it('without a bot token nothing is sent, but late reminders are still cleared', async () => {
    await due('42', 206, NOW - 20 * MIN);
    await due('43', 206, NOW - MIN);
    const stats = await sendDueReminders(env, null, NOW);
    expect(stats).toMatchObject({ sent: 0, expired: 1 });
    expect(await left()).toBe(1);
  });

  it("clears yesterday's request counts at 00:05 TCT", async () => {
    const at = Date.UTC(2026, 9, 16, 0, 5);
    await countUse(env, '42', at - 86_400_000);
    expect((await sendDueReminders(env, null, at)).usageDeleted).toBe(1);
  });
});

describe('Remind me: the cron trigger', () => {
  it('the reminder trigger runs the sender (even with the recorder off)', async () => {
    const { createExecutionContext, createScheduledController, waitOnExecutionContext } = await import('cloudflare:test');
    const worker = (await import('../src/index')).default;
    const { REMINDER_CRON } = await import('../src/discord/reminders');
    await saveReminder(env, '42', business, { country: 'jap', itemId: 206, remindAt: Date.now() - 20 * MIN });
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ cron: REMINDER_CRON, scheduledTime: Date.now() }), { ...env, COLLECTOR_ENABLED: 'false' } as any, ctx);
    await waitOnExecutionContext(ctx);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM discord_reminders').first<{ n: number }>())!.n).toBe(0);
  });
});
