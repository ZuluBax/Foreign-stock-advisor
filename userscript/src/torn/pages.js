// Reads Torn pages the player has opened themselves (never fetches torn.com). Layouts were observed on
// the live site, not guessed — see docs/torn-pages.md. Torn's class names end in build hashes that
// change on deploys, so everything here matches class-name PREFIXES only, and anything TornTools adds
// (data-tt-*, tt-* classes, its Profit column and landing time) is ignored.

const byPrefix = (root, prefix) =>
  [...root.querySelectorAll('*')].find((el) => typeof el.className === 'string' && el.className.split(/\s+/).some((c) => c.startsWith(prefix))) ?? null;

const toInt = (text) => {
  const digits = String(text ?? '').replace(/[^0-9]/g, '');
  return digits ? Number(digits) : null;
};

/** The page's h4 title, e.g. "Switzerland" abroad, "Traveling" in flight. */
function pageTitle(root) {
  const h4 = [...root.querySelectorAll('h4')].find((el) => String(el.className).split(/\s+/).some((c) => c.startsWith('title___')));
  return h4?.textContent.trim() ?? null;
}

/**
 * Abroad shop: { countryName, purchased, capacity, items: [{ id, name, qty, price }] } or null.
 * Item ids come from Torn's own buy forms: form#item-<ID>-form.
 */
export function parseAbroadShop(doc) {
  const root = doc.getElementById('travel-root');
  if (!root) return null;
  const forms = [...root.querySelectorAll('form[id^="item-"][id$="-form"]')];
  if (!forms.length) return null;

  const items = [];
  for (const f of forms) {
    const id = Number(f.id.match(/^item-(\d+)-form$/)?.[1]);
    const row = f.closest('li');
    if (!Number.isInteger(id) || !row) continue;
    const stockCell = byPrefix(row, 'tabletColC___');
    // The cell reads "stock 1,234": "stock" is a screen-reader label; take only the number.
    const qty = toInt(stockCell?.textContent);
    const price = toInt(byPrefix(row, 'displayPrice___')?.textContent);
    if (qty === null || price === null) continue;
    items.push({ id, name: byPrefix(row, 'itemName___')?.textContent.trim() ?? '', qty, price });
  }
  if (!items.length) return null;

  // "You have purchased 0 / 28 items so far." — carry capacity straight from Torn.
  const m = root.textContent.match(/purchased\s+([\d,]+)\s*\/\s*([\d,]+)\s+items/i);
  return {
    countryName: pageTitle(root),
    purchased: m ? toInt(m[1]) : null,
    capacity: m ? toInt(m[2]) : null,
    items,
  };
}

/** "1h 58m 16s" -> milliseconds (null if unreadable). */
export function parseDuration(text) {
  const m = String(text ?? '').match(/^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$/);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000;
}

/** In flight: { from, to, remainingMs } from Torn's own "Zurich to Torn." text and <time datetime>. */
export function parseFlight(doc) {
  const root = doc.getElementById('travel-root');
  if (!root) return null;
  const section = byPrefix(root, 'flightProgressSection___');
  if (!section) return null;
  const lineBox = byPrefix(section, 'progressTextLineBreaker___');
  const route = [...(lineBox?.querySelectorAll('span') ?? [])].map((s) => s.textContent.trim()).find((t) => /^.+ to .+\.?$/.test(t));
  const m = route?.match(/^(.+?) to (.+?)\.?$/);
  const remainingMs = parseDuration(root.querySelector('time[datetime]')?.getAttribute('datetime'));
  if (!m || remainingMs === null) return null;
  return { from: m[1], to: m[2], remainingMs };
}
