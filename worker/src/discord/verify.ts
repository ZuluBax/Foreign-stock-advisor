// Discord signs every interaction with Ed25519. We must reject anything that doesn't verify:
// Discord sends a deliberately bad signature when the endpoint URL is saved and refuses the URL
// unless we answer 401, and without the check anyone could post fake commands to us.
// https://discord.com/developers/docs/interactions/overview#setting-up-an-endpoint-validating-security-request-headers

const HEX_RE = /^[0-9a-f]+$/i;

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !HEX_RE.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// Importing a key costs a little CPU; the public key never changes within an isolate.
let keyCache: { hex: string; key: CryptoKey } | null = null;

async function publicKey(hex: string): Promise<CryptoKey | null> {
  if (keyCache?.hex === hex) return keyCache.key;
  const raw = hexToBytes(hex);
  if (!raw || raw.length !== 32) return null;
  const key = await crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
  keyCache = { hex, key };
  return key;
}

/** True only when `signature` (hex) is Discord's signature of timestamp + body for this app's public key. */
export async function verifyDiscordSignature(publicKeyHex: string, signatureHex: string | null, timestamp: string | null, body: string): Promise<boolean> {
  if (!signatureHex || !timestamp) return false;
  const sig = hexToBytes(signatureHex);
  if (!sig || sig.length !== 64) return false;
  const key = await publicKey(publicKeyHex);
  if (!key) return false;
  try {
    return await crypto.subtle.verify('Ed25519', key, sig, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}
