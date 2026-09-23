import type { Env } from '../env';
import { json } from '../lib/http';

export async function getConfig(env: Env): Promise<Response> {
  const [dest, items, links] = await env.DB.batch([
    env.DB.prepare(`SELECT id, name, flag, flight_minutes FROM destinations WHERE active = 1 ORDER BY flight_minutes`),
    env.DB.prepare(`SELECT id, name, torn_item_id, category, prediction_enabled FROM items WHERE active = 1 ORDER BY name`),
    env.DB.prepare(`SELECT item_id, destination_id FROM item_destinations`),
  ]);
  const byItem = new Map<string, string[]>();
  for (const l of (links!.results as { item_id: string; destination_id: string }[])) {
    byItem.set(l.item_id, [...(byItem.get(l.item_id) ?? []), l.destination_id]);
  }
  return json(
    {
      destinations: (dest!.results as any[]).map((d) => ({ id: d.id, name: d.name, flag: d.flag, flightMinutes: d.flight_minutes })),
      items: (items!.results as any[]).map((i) => ({
        id: i.id,
        name: i.name,
        tornItemId: i.torn_item_id,
        category: i.category,
        predictionEnabled: i.prediction_enabled === 1,
        supportedCountries: byItem.get(i.id) ?? [],
      })),
    },
    200,
    // Config changes rarely; let edge/browsers cache briefly.
    { 'Cache-Control': 'public, max-age=300' },
  );
}
