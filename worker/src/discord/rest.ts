// The one call the bot makes TO Discord: a direct message (for "Remind me"). Everything else is
// Discord calling us. Needs the bot token as a Worker secret (DISCORD_BOT_TOKEN).
// https://discord.com/developers/docs/resources/user#create-dm

const API = 'https://discord.com/api/v10';
// Discord requires this User-Agent shape for bot calls.
const USER_AGENT = 'DiscordBot (https://tfsfa-api.flightadvisor.workers.dev, 1)';
// Discord JSON error code: the player has DMs from server members turned off (or blocked the bot).
const CANNOT_DM_USER = 50007;

/** 'sent'; 'blocked' = this player can't get DMs, don't retry; 'retry' = rate limit or Discord trouble. */
export type DmResult = 'sent' | 'blocked' | 'retry';
export type SendDm = (discordUserId: string, content: string) => Promise<DmResult>;

export function discordDm(token: string, fetcher: typeof fetch = fetch): SendDm {
  const call = (path: string, body: unknown) =>
    fetcher(`${API}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify(body),
    });

  const outcome = async (res: Response): Promise<DmResult> => {
    if (res.ok) return 'sent';
    if (res.status === 429 || res.status >= 500) return 'retry';
    const err = (await res.json().catch(() => null)) as { code?: number } | null;
    if (err?.code === CANNOT_DM_USER || res.status === 403 || res.status === 404) return 'blocked';
    // 401 (bad token) and anything unexpected: log loudly, keep the reminder so a fixed token still sends it.
    console.error('discord DM failed', { status: res.status, code: err?.code });
    return 'retry';
  };

  return async (discordUserId, content) => {
    const channel = await call('/users/@me/channels', { recipient_id: discordUserId });
    if (!channel.ok) return outcome(channel);
    const { id } = (await channel.json()) as { id: string };
    // No pings from inside a DM: the text is ours, but be strict anyway.
    return outcome(await call(`/channels/${id}/messages`, { content, allowed_mentions: { parse: [] } }));
  };
}
