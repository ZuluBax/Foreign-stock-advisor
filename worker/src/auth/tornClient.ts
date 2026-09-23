import { HttpError } from '../lib/http';

export interface TornIdentity {
  tornUserId: number;
  name: string;
}

// Torn returns HTTP 200 with { error: { code, error } } on failure.
// Codes we translate for the user; anything else is a generic upstream failure.
const TORN_ERRORS: Record<number, [number, string, string]> = {
  2: [401, 'invalid_key', 'That Torn API key is not valid.'],
  5: [429, 'torn_rate_limited', 'Torn is rate-limiting this key. Try again in a minute.'],
  8: [403, 'torn_ip_blocked', 'Torn has temporarily blocked requests. Try again later.'],
  10: [403, 'key_owner_jailed', 'That key belongs to a player in federal jail.'],
  13: [401, 'key_inactive', 'That key is disabled because its owner has been inactive.'],
  18: [401, 'key_paused', 'That key is paused by its owner.'],
};

/** Calls Torn once to find out who owns a key. The key goes in a header, not the URL, so it can't land in logs. */
export async function fetchTornIdentity(apiBase: string, apiKey: string, fetcher: typeof fetch = fetch): Promise<TornIdentity> {
  let res: Response;
  try {
    res = await fetcher(`${apiBase.replace(/\/$/, '')}/user/basic`, {
      headers: { Authorization: `ApiKey ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new HttpError(502, 'torn_unreachable', 'Could not reach Torn. Try again shortly.');
  }
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new HttpError(502, 'torn_bad_response', 'Torn sent an unexpected response.');
  }
  if (body?.error) {
    const mapped = TORN_ERRORS[body.error.code as number];
    if (mapped) throw new HttpError(mapped[0], mapped[1], mapped[2]);
    throw new HttpError(502, 'torn_error', `Torn API error ${body.error.code}.`);
  }
  const id = body?.profile?.id;
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(502, 'torn_bad_response', 'Torn sent an unexpected response.');
  return { tornUserId: id, name: String(body.profile.name ?? '') };
}
