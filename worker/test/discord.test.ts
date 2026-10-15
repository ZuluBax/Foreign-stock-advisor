import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { handleDiscordInteraction } from '../src/discord/interactions';
import { HttpError } from '../src/lib/http';

// Test-only private key matching DISCORD_PUBLIC_KEY in vitest.config.ts. Not the real app's key.
const TEST_PRIVATE_PKCS8 = 'MC4CAQAwBQYDK2VwBCIEIOTeFpTbR2WvjfdjwCwIbvUH0pb77W1N+b92QEzqr7Bp';

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sign(timestamp: string, body: string): Promise<string> {
  const der = Uint8Array.from(atob(TEST_PRIVATE_PKCS8), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(timestamp + body)));
}

async function signedRequest(payload: unknown, { tamper = false } = {}): Promise<Request> {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await sign(timestamp, body);
  return new Request('https://api.test/discord/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp },
    body: tamper ? body.replace('}', ',"x":1}') : body,
  });
}

const command = (roles: string[] | null) => ({
  type: 2,
  data: { name: 'me' },
  ...(roles ? { member: { roles, user: { id: '42' } } } : { user: { id: '42' } }),
});

describe('POST /discord/interactions', () => {
  it('answers a signed PING with PONG (Discord checks this when the URL is saved)', async () => {
    const res = await SELF.fetch(await signedRequest({ type: 1 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 1 });
  });

  it('rejects a missing signature with 401', async () => {
    const res = await SELF.fetch('https://api.test/discord/interactions', { method: 'POST', body: JSON.stringify({ type: 1 }) });
    expect(res.status).toBe(401);
  });

  it('rejects a body changed after signing with 401', async () => {
    const res = await SELF.fetch(await signedRequest({ type: 1 }, { tamper: true }));
    expect(res.status).toBe(401);
  });

  it('rejects a garbage signature with 401', async () => {
    const res = await SELF.fetch('https://api.test/discord/interactions', {
      method: 'POST',
      headers: { 'X-Signature-Ed25519': 'zz'.repeat(64), 'X-Signature-Timestamp': '1' },
      body: '{"type":1}',
    });
    expect(res.status).toBe(401);
  });

  it('turns away members without the Verified role, privately', async () => {
    const res = await SELF.fetch(await signedRequest(command(['999'])));
    const data = await res.json<any>();
    expect(data.type).toBe(4);
    expect(data.data.flags).toBe(64);
    expect(data.data.content).toContain('Verify with the YATA bot');
  });

  it('lets Verified members through', async () => {
    const res = await SELF.fetch(await signedRequest(command(['111'])));
    const data = await res.json<any>();
    expect(data.data.content).toContain('Travel:');
    expect(data.data.flags).toBe(64);
  });

  it('tells DM users to use the server', async () => {
    const res = await SELF.fetch(await signedRequest(command(null)));
    expect((await res.json<any>()).data.content).toContain('TFSFA Discord server');
  });

  it('is open to every member while no Verified role is set (YATA down)', async () => {
    const res = await handleDiscordInteraction(await signedRequest(command([])), { ...env, DISCORD_VERIFIED_ROLE_ID: undefined });
    expect((await res.json<any>()).data.content).toContain('Travel:');
  });

  it('is off (503) until the public key is set', async () => {
    await expect(handleDiscordInteraction(await signedRequest({ type: 1 }), { ...env, DISCORD_PUBLIC_KEY: undefined })).rejects.toMatchObject({ status: 503 } satisfies Partial<HttpError>);
  });
});

const me = (roles: string[]) => ({ type: 2, data: { name: 'me' }, member: { roles: ['111', ...roles], user: { id: '42' } } });
const reply = async (payload: unknown) => (await (await SELF.fetch(await signedRequest(payload))).json<any>()).data;

describe('travel from roles (/me)', () => {
  it('no travel role: Standard, no book, and tells them where to pick', async () => {
    const d = await reply(me([]));
    expect(d.flags).toBe(64);
    expect(d.content).toContain('Standard');
    expect(d.content).toContain('no travel role yet');
    expect(d.content).toContain('Travel book: **no**');
  });

  it('reads travel type and book from roles', async () => {
    const d = await reply(me(['202', '205']));
    expect(d.content).toContain('Airstrip');
    expect(d.content).toContain('Travel book: **yes**');
    expect(d.content).not.toContain('no travel role');
  });

  it('two travel roles (mod mistake): uses the faster one', async () => {
    const d = await reply(me(['201', '204']));
    expect(d.content).toContain('Business class');
  });

  it('ignores roles that are not travel roles', async () => {
    const d = await reply(me(['999', '203']));
    expect(d.content).toContain('Private (WLT)');
  });

  it('a role var left unset never matches', async () => {
    const { travelFromRoles } = await import('../src/discord/playerRoles');
    expect(travelFromRoles({ ...env, DISCORD_ROLE_BOOK: undefined } as any, ['205', ''])).toMatchObject({ travelBook: false });
  });
});

describe('when stock data is unavailable (feed down / empty database)', () => {
  it('commands get a friendly private message, not a failed interaction', async () => {
    const d = await reply({ type: 2, data: { name: 'stock', options: [{ name: 'country', value: 'jap' }] }, member: { roles: ['111'], user: { id: '42' } } });
    expect(d.flags).toBe(64);
    expect(d.content).toContain('unavailable right now');
  });

  it('autocomplete returns an empty list', async () => {
    const res = await SELF.fetch(await signedRequest({ type: 4, data: { name: 'restock', options: [{ name: 'country', value: 'jap' }, { name: 'item', value: 'xa', focused: true }] } }));
    expect(await res.json()).toEqual({ type: 8, data: { choices: [] } });
  });
});
