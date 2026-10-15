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
  data: { name: 'restock' },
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
    expect(data.data.content).toContain('/restock');
    expect(data.data.flags).toBe(64);
  });

  it('tells DM users to use the server', async () => {
    const res = await SELF.fetch(await signedRequest(command(null)));
    expect((await res.json<any>()).data.content).toContain('TFSFA Discord server');
  });

  it('is open to every member while no Verified role is set (YATA down)', async () => {
    const res = await handleDiscordInteraction(await signedRequest(command([])), { ...env, DISCORD_VERIFIED_ROLE_ID: undefined });
    expect((await res.json<any>()).data.content).toContain('/restock');
  });

  it('is off (503) until the public key is set', async () => {
    await expect(handleDiscordInteraction(await signedRequest({ type: 1 }), { ...env, DISCORD_PUBLIC_KEY: undefined })).rejects.toMatchObject({ status: 503 } satisfies Partial<HttpError>);
  });
});
