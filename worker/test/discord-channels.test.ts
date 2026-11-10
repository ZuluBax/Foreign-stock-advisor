import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleDiscordInteraction } from '../src/discord/interactions';
import { resetDiscordCache } from '../src/discord/data';
import { resetPredictionsCache } from '../src/routes/predictions';
import { channelName, countryFromChannel } from '../src/discord/channels';
import { DESTINATION_LIST } from '../src/discord/commands';
import { itemChoices } from '../src/discord/answers';
import { usedToday } from '../src/discord/usage';
import { seedJapan, signedRequest } from './discord-helpers';

const NOW = Date.now();
const member = { roles: ['111'], user: { id: '42' } };
const run = async (payload: unknown) => (await (await handleDiscordInteraction(await signedRequest(payload), env)).json<any>());
const cmd = (name: string, channel: string, options: unknown[] = []) => ({ type: 2, data: { name, options }, member, channel: { name: channel } });
const autocomplete = (channel: string, typed: string, options: unknown[] = []) => ({
  type: 4,
  data: { name: 'restock', options: [{ name: 'item', value: typed, focused: true }, ...options] },
  channel: { name: channel },
});

beforeEach(() => {
  resetDiscordCache();
  resetPredictionsCache();
});

describe('which country a channel is about', () => {
  it('every channel the setup script makes is recognised as its own country', () => {
    for (const d of DESTINATION_LIST) expect(countryFromChannel(channelName(d))).toBe(d.id);
  });

  it('matches names, flags and common short names', () => {
    expect(countryFromChannel('🇯🇵-japan')).toBe('jap');
    expect(countryFromChannel('japan')).toBe('jap');
    expect(countryFromChannel('🇯🇵-chat')).toBe('jap');
    expect(countryFromChannel('south-africa-trips')).toBe('sou');
    expect(countryFromChannel('uk')).toBe('uni');
    expect(countryFromChannel('cayman')).toBe('cay');
    expect(countryFromChannel('dubai')).toBe('uae');
  });

  it('Hawaii gets the US flag, and the old 🏝️ channel still counts as Hawaii', () => {
    expect(channelName(DESTINATION_LIST.find((d) => d.id === 'haw')!)).toBe('🇺🇸-hawaii');
    expect(countryFromChannel('🏝️-hawaii')).toBe('haw');
  });

  it('other channels, and words that only contain a short name, are not countries', () => {
    for (const name of ['general', 'trip-planning', 'ukulele', 'africa', undefined, null, '']) expect(countryFromChannel(name)).toBeNull();
  });
});

describe('commands in a country channel', () => {
  it('/stock needs no country in #🇯🇵-japan', async () => {
    await seedJapan(NOW);
    expect((await run(cmd('stock', '🇯🇵-japan'))).data.content).toContain('**Japan**');
  });

  it('a country picked in the command beats the channel', async () => {
    await seedJapan(NOW);
    const d = (await run(cmd('stock', '🇯🇵-japan', [{ name: 'country', value: 'can' }]))).data;
    expect(d.content).toContain('Canada');
  });

  it('outside a country channel with no country: asks, and does not use a request', async () => {
    await seedJapan(NOW);
    const d = (await run(cmd('stock', 'general'))).data;
    expect(d.flags).toBe(64);
    expect(d.content).toContain('Which country?');
    expect(await usedToday(env, '42')).toBe(0);
  });

  it('/restock in #🇯🇵-japan with just the item', async () => {
    await seedJapan(NOW);
    expect((await run(cmd('restock', '🇯🇵-japan', [{ name: 'item', value: '206' }]))).data.content).toContain('**Xanax** · Japan');
  });

  it('/restock outside a country channel: an item picked from the every-country list brings its country', async () => {
    await seedJapan(NOW);
    expect((await run(cmd('restock', 'general', [{ name: 'item', value: 'can:206' }]))).data.content).toContain('**Xanax** · Canada');
  });
});

describe('item suggestions', () => {
  it('in a country channel: only that country, plain ids', async () => {
    await seedJapan(NOW);
    const res = await run(autocomplete('🇯🇵-japan', 'xan'));
    expect(res.data.choices).toEqual([{ name: 'Xanax (sold out)', value: '206' }]);
  });

  it('elsewhere: every country, each pick labelled and carrying its country', async () => {
    await seedJapan(NOW);
    const res = await run(autocomplete('general', 'xan'));
    expect(res.data.choices).toEqual([
      { name: 'Xanax · 🇯🇵 Japan (sold out)', value: 'jap:206' },
      { name: 'Xanax · 🇨🇦 Canada (120 in stock)', value: 'can:206' },
    ]);
  });

  it('the country picked in the command wins over the channel', async () => {
    await seedJapan(NOW);
    expect(await itemChoices(env, 'can', 'xan')).toEqual([{ name: 'Xanax (120 in stock)', value: '206' }]);
    const res = await run(autocomplete('🇯🇵-japan', 'xan', [{ name: 'country', value: 'can' }]));
    expect(res.data.choices).toEqual([{ name: 'Xanax (120 in stock)', value: '206' }]);
  });
});

describe('#📖-commands guide', () => {
  it('mentions every command, the daily limit, and fits in one Discord message', async () => {
    const { guideText, GUIDE_CHANNEL_NAME } = await import('../src/discord/guide');
    const { COMMANDS } = await import('../src/discord/commands');
    const text = guideText(20);
    for (const c of COMMANDS) expect(text).toContain(`\`/${c.name}\``);
    expect(text).toContain('20 requests a day');
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(countryFromChannel(GUIDE_CHANNEL_NAME)).toBeNull(); // never mistaken for a country channel
  });
});
