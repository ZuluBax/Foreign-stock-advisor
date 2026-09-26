// Testing aid: lets an allow-listed tester switch THEIR OWN account between Free and Premium,
// so the real server-side Premium path can be exercised without payments existing yet.
// It writes/cancels ordinary subscription rows (provider 'tester'), so nothing is faked downstream.

import type { Env } from '../env';
import type { AuthedUser } from '../auth/sessions';
import { freePremiumUntil, loadSubscription } from '../auth/sessions';
import { HttpError, json } from '../lib/http';

const TESTER_PREMIUM_DAYS = 30;

export async function setTesterPlan(env: Env, user: AuthedUser, body: Record<string, unknown>, now = Date.now()): Promise<Response> {
  if (!user.isTester) throw new HttpError(403, 'not_tester', 'Only testers can switch plans.');
  const plan = body.plan;
  if (plan !== 'free' && plan !== 'premium') throw new HttpError(400, 'bad_plan', 'plan must be "free" or "premium".');

  if (plan === 'premium') {
    await env.DB.prepare(
      `INSERT INTO subscriptions (user_id, torn_user_id, plan, status, started_at, expires_at, provider, reference, created_at)
       VALUES (?1, ?2, 'premium', 'active', ?3, ?4, 'tester', ?5, ?3)`,
    )
      .bind(user.userId, user.tornUserId, now, now + TESTER_PREMIUM_DAYS * 86_400_000, `tester:${user.userId}:${now}`)
      .run();
  } else {
    // Cancels every active subscription for this tester (not just tester ones), so "free" is really free.
    await env.DB.prepare(`UPDATE subscriptions SET status = 'cancelled' WHERE user_id = ? AND status = 'active'`).bind(user.userId).run();
  }
  const sub = await loadSubscription(env.DB, user.userId, now, freePremiumUntil(env));
  return json({ user: { tornUserId: user.tornUserId, ...sub, isTester: true, isAdmin: user.isAdmin } });
}
