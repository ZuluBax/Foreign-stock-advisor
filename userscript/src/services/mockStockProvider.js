// DEMO DATA ONLY. Lets the panel be built and tested before real data exists.
// Everything it returns is tagged source: 'mock' and the UI shows a DEMO badge.
// Never send these observations to the backend.

import { ForeignStockProvider } from './stockProvider.js';

const MINUTE = 60_000;

// Deterministic fixture: stock sold out 42 minutes ago, last seen 3 minutes ago.
const FIXTURES = {
  'jap:xanax': { stock: 0, price: 830_000, lastSeenMinutesAgo: 3 },
};

export class MockStockProvider extends ForeignStockProvider {
  constructor(now = () => Date.now()) {
    super();
    this.now = now;
  }

  async getCurrentStock(destinationId, itemId) {
    const f = FIXTURES[`${destinationId}:${itemId}`];
    if (!f) return null;
    return {
      destinationId,
      itemId,
      stock: f.stock,
      price: f.price,
      observedAt: this.now() - f.lastSeenMinutesAgo * MINUTE,
      source: 'mock',
      confidence: 'demo',
    };
  }

  async getHistoricalStock(destinationId, itemId, { limit = 12 } = {}) {
    const current = await this.getCurrentStock(destinationId, itemId);
    if (!current) return [];
    // Simple sell-down curve every 5 minutes ending at the current observation.
    const out = [];
    for (let i = limit - 1; i >= 0; i--) {
      out.push({
        ...current,
        stock: Math.max(0, (i - 8) * 60),
        observedAt: current.observedAt - i * 5 * MINUTE,
      });
    }
    return out;
  }
}
