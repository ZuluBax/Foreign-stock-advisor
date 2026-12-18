import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isViewing } from '../src/services/viewing.js';

// Torn's scripting rules: a script may only read a page the player has manually loaded AND is actively
// viewing. It must not extract data from unfocused pages to send elsewhere or raise alerts.
const doc = (over = {}) => ({ visibilityState: 'visible', hasFocus: () => true, ...over });

describe('isViewing', () => {
  it('is true when the tab is visible and the window has focus', () => {
    expect(isViewing(doc())).toBe(true);
  });
  it('is false when the tab is hidden (another tab is in front)', () => {
    expect(isViewing(doc({ visibilityState: 'hidden' }))).toBe(false);
  });
  it('is false when the tab is visible but the window is not focused (for example another window is in use)', () => {
    expect(isViewing(doc({ hasFocus: () => false }))).toBe(false);
  });
  it('is false for any other visibility state, such as prerender', () => {
    expect(isViewing(doc({ visibilityState: 'prerender' }))).toBe(false);
  });
  it('in the Torn PDA app, where focus is unreliable, only visibility counts', () => {
    expect(isViewing(doc({ hasFocus: () => false }), { requireFocus: false })).toBe(true);
    expect(isViewing(doc({ visibilityState: 'hidden' }), { requireFocus: false })).toBe(false);
  });
  it('copes with a document that has no hasFocus function', () => {
    expect(isViewing({ visibilityState: 'visible' })).toBe(true);
  });
});

describe('the travel-page reader only runs while the player is viewing', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const read = main.slice(main.indexOf('const read = () => {'));
  it('checks isViewing before it reads or parses anything from the page', () => {
    const gate = read.indexOf('isViewing(document');
    expect(gate).toBeGreaterThan(-1);
    for (const parser of ['parseAbroadShop(document)', 'parseFlight(document)', 'parseTravelAgency(document)', 'parseDestinationCities(document)']) {
      const at = read.indexOf(parser);
      if (at > -1) expect(gate, parser).toBeLessThan(at);
    }
  });
  it('re-reads when the player comes back to the tab or window, so nothing is missed', () => {
    expect(main).toMatch(/addEventListener\('visibilitychange'/);
    expect(main).toMatch(/addEventListener\('focus'/);
  });
});
