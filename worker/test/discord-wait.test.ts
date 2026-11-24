// "Max wait abroad" in the Discord bot (owner 2026-11-17: an optional `wait` choice on /restock and
// /besttrips, picked each time; a Remind-me DM keeps the wait of the answer it came from).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleDiscordInteraction } from '../src/discord/interactions';
import { resetDiscordCache } from '../src/discord/data';
import { resetPredictionsCache } from '../src/routes/predictions';
import { bestTripsAnswer, restockReply } from '../src/discord/answers';
import { COMMANDS } from '../src/discord/commands';
import { parseRemindId, remindButton, saveReminder, sendDueReminders } from '../src/discord/reminders';
import { seedJapan, seedJapanWithAims, signedRequest } from './discord-helpers';

const MIN = 60_000;
const NOW = Date.now();
const airstrip = { method: 'airstrip', travelBook: false, methodChosen: true };
// 111 = Verified, 204 = Business (vitest.config.ts).
// 202 = Airstrip: a long enough flight that the answer says "Leave at" (with a Remind-me button).
const member = { roles: ['111', '202'], user: { id: '42' } };
const run = async (payload: unknown, overrides: Record<string, unknown> = {}) =>
  (await (await handleDiscordInteraction(await signedRequest(payload), { ...env, BIAS_SHIFT_ITEMS: '', ...overrides } as any)).json<any>());
const leaveAt = (text: string) => /Leave at\*\* \*\*(\d\d:\d\d) TCT/.exec(text)?.[1] ?? null;

beforeEach(() => {
  resetDiscordCache();
  resetPredictionsCache();
});

describe('command list', () => {
  it('/restock and /besttrips have an optional wait choice: 0, 5, 10, 15, 20 min', () => {
    for (const name of ['restock', 'besttrips']) {
      const c = COMMANDS.find((x) => x.name === name) as { options?: any[] };
      const wait = c.options?.find((o) => o.name === 'wait');
      expect(wait, name).toMatchObject({ type: 4, required: false });
      expect(wait.choices.map((ch: any) => ch.value), name).toEqual([0, 5, 10, 15, 20]);
      expect(wait.choices[0].name).toContain("Don't wait");
    }
  });
});

describe('/restock with a wait', () => {
  it('no wait: the plain aim, as before', async () => {
    await seedJapanWithAims(NOW);
    const r = await restockReply({ ...env, BIAS_SHIFT_ITEMS: '' } as any, airstrip, 'jap', '206', NOW);
    expect(r.text).toMatch(/Aiming to land \d+ min after the restock/);
    expect(r.text).not.toContain('waiting up to');
  });

  it('restocks that come early: up to 20 min aims before the restock, says how long you may wait, and leaves earlier', async () => {
    await seedJapanWithAims(NOW, [0, -6, -12]); // early restocks, stock gone in 10 min: landing early and waiting pays
    const e = { ...env, BIAS_SHIFT_ITEMS: '' } as any;
    const none = await restockReply(e, airstrip, 'jap', '206', NOW);
    resetDiscordCache();
    const wait = await restockReply(e, airstrip, 'jap', '206', NOW, 20);
    expect(wait.text).toContain('waiting up to 20 min');
    expect(wait.text).toMatch(/Aiming to land \d+ min before the predicted restock/);
    expect(wait.text).toMatch(/to land between \d+ min before and \d+ min after the restock/);
    expect(wait.text).not.toMatch(/land -\d/); // never a negative number of minutes
    expect(wait.remindAt).not.toBeNull();
    expect(wait.remindAt!).toBeLessThan(none.remindAt!);
    expect(leaveAt(wait.text)).not.toBe(leaveAt(none.text));
  });

  it('a shelf with too few checked guesses to plan a wait says so and gives the no-wait advice', async () => {
    await seedJapan(NOW);
    const r = await restockReply(env, airstrip, 'jap', '206', NOW, 15);
    expect(r.text).toContain('Not enough checked guesses here to plan a wait');
    expect(r.text).not.toContain('waiting up to');
  });

  it('the command passes the wait through, and the Remind-me button keeps it', async () => {
    await seedJapanWithAims(NOW);
    const d = (await run({ type: 2, data: { name: 'restock', options: [{ name: 'item', value: '206' }, { name: 'country', value: 'jap' }, { name: 'wait', value: 15 }] }, member }, { DISCORD_BOT_TOKEN: 't' })).data;
    expect(d.content).toContain('waiting up to 15 min');
    const id = d.components[0].components[0].custom_id;
    expect(parseRemindId(id)).toMatchObject({ country: 'jap', itemId: 206, maxWaitMin: 15 });
  });
});

describe('Remind me with a wait', () => {
  it('buttons: old ones (no wait) still work; the wait must be one of the choices', () => {
    expect(parseRemindId('remind:jap:206:1800000')).toEqual({ country: 'jap', itemId: 206, remindAt: 1_800_000_000, maxWaitMin: 0 });
    const id = remindButton('jap', 206, 1_800_000_000, false, 10)[0]!.components[0]!.custom_id;
    expect(id).toBe('remind:jap:206:1800000:10');
    expect(parseRemindId(id)).toEqual({ country: 'jap', itemId: 206, remindAt: 1_800_000_000, maxWaitMin: 10 });
    for (const bad of ['remind:jap:206:1800000:7', 'remind:jap:206:1800000:x', 'remind:jap:206:1800000:20:1']) expect(parseRemindId(bad)).toBeNull();
  });

  it('pressing saves the wait, and the DM is a fresh answer with that wait', async () => {
    await seedJapanWithAims(NOW);
    const custom_id = remindButton('jap', 206, NOW + 30 * MIN, false, 20)[0]!.components[0]!.custom_id;
    await run({ type: 3, data: { custom_id }, member, message: { content: 'x' } }, { DISCORD_BOT_TOKEN: 't' });
    const row = await env.DB.prepare('SELECT max_wait_min FROM discord_reminders').first<{ max_wait_min: number }>();
    expect(row!.max_wait_min).toBe(20);

    await env.DB.prepare('DELETE FROM discord_reminders').run();
    await saveReminder(env, '42', airstrip, { country: 'jap', itemId: 206, remindAt: NOW - MIN, maxWaitMin: 20 });
    const sent: string[] = [];
    resetDiscordCache();
    await sendDueReminders({ ...env, BIAS_SHIFT_ITEMS: '' } as any, async (_to, content) => { sent.push(content); return 'sent'; }, NOW);
    // Either the DM (with the wait) or the reminder moved to the new leave time; never the no-wait answer.
    const left = await env.DB.prepare('SELECT max_wait_min FROM discord_reminders').first<{ max_wait_min: number }>();
    if (sent.length) expect(sent[0]).toContain('waiting up to 20 min');
    else expect(left!.max_wait_min).toBe(20);
  });
});

describe('/besttrips with a wait', () => {
  it('answers with the wait in the title and stays under 2000 chars', async () => {
    await seedJapanWithAims(NOW);
    const text = await bestTripsAnswer({ ...env, BIAS_SHIFT_ITEMS: '' } as any, airstrip, NOW, 10);
    expect(text).toContain('Best trips if you leave now');
    expect(text).toContain('waiting up to 10 min');
    expect(text.length).toBeLessThanOrEqual(2000);
  });
});
