// Foreign-market items the panel knows about. supportedCountries is a seed
// list only — Phase 2 replaces it with what real observations show is sold where.

export const ITEM_CATEGORIES = Object.freeze(['drug', 'flower', 'plushie', 'other']);

export const ITEMS = Object.freeze([
  {
    id: 'xanax',
    name: 'Xanax',
    tornItemId: 206,
    category: 'drug',
    icon: '💊',
    supportedCountries: ['can', 'uni', 'jap', 'sou'], // seen in the YATA feed, 2026-09-23
    predictionEnabled: true,
    active: true,
  },
]);

export function getItem(id) {
  return ITEMS.find((i) => i.id === id) ?? null;
}

export function activeItems() {
  return ITEMS.filter((i) => i.active);
}
