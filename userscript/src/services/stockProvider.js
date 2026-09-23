// ForeignStockProvider contract. Every provider returns observations shaped as:
//   { destinationId, itemId, stock, price, observedAt (UTC ms), source, confidence }
// `source` is mandatory so nothing downstream can mistake demo/mock data for
// real observations.

export const OBSERVATION_SOURCES = Object.freeze(['mock', 'worker', 'api', 'third_party', 'userscript']);

export function validateObservation(o) {
  const errors = [];
  if (!o || typeof o !== 'object') return ['observation must be an object'];
  if (typeof o.destinationId !== 'string' || !o.destinationId) errors.push('destinationId required');
  if (typeof o.itemId !== 'string' || !o.itemId) errors.push('itemId required');
  if (!Number.isInteger(o.stock) || o.stock < 0) errors.push('stock must be a non-negative integer');
  if (!Number.isInteger(o.price) || o.price < 0) errors.push('price must be a non-negative integer');
  if (!Number.isFinite(o.observedAt)) errors.push('observedAt must be a UTC ms timestamp');
  if (!OBSERVATION_SOURCES.includes(o.source)) errors.push(`source must be one of ${OBSERVATION_SOURCES.join(', ')}`);
  return errors;
}

/**
 * Base class documenting the interface. Subclasses override all three methods.
 * Methods are async so network-backed providers fit without changing callers.
 */
export class ForeignStockProvider {
  /** @returns {Promise<object|null>} latest observation for destination+item */
  async getCurrentStock(_destinationId, _itemId) {
    throw new Error('not implemented');
  }

  /** @returns {Promise<object[]>} observations, oldest first */
  async getHistoricalStock(_destinationId, _itemId, _opts = {}) {
    throw new Error('not implemented');
  }

  /** @returns {Promise<object|null>} */
  async getLastObservation(destinationId, itemId) {
    return this.getCurrentStock(destinationId, itemId);
  }
}
