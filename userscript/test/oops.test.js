// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { oops, oopsBox } from '../src/ui/oops.js';

describe('funny error lines', () => {
  it('jokes in the headline, keeps the real reason underneath', () => {
    const e = oops({ status: 404, message: 'No such endpoint.' }, "Couldn't load stock");
    expect(e.headline).toBe('✈️ 404 — this page flew to Mexico and forgot to come back.');
    expect(e.detail).toBe("Couldn't load stock: No such endpoint. (error 404)");
  });

  it('has a line for server trouble, too many requests, sign-in and a lost connection', () => {
    expect(oops({ status: 500, message: 'x' }, 'a').headline).toMatch(/mugged abroad/);
    expect(oops({ status: 429, message: 'x' }, 'a').headline).toMatch(/breather/);
    expect(oops({ status: 401, message: 'x' }, 'a').headline).toMatch(/sign in again/);
    expect(oops(new Error('Network error'), 'a')).toEqual({ headline: expect.stringMatching(/Lost signal/), detail: 'a: Network error' });
    expect(oops({ status: 418, message: 'teapot' }, 'a').headline).toMatch(/plushie/);
  });

  it('draws both lines, and still shows old plain messages as they were', () => {
    const box = oopsBox(oops({ status: 404, message: 'gone' }, 'Loading'));
    expect(box.textContent).toBe('✈️ 404 — this page flew to Mexico and forgot to come back.Loading: gone (error 404)');
    expect(oopsBox('Collecting data — check back in a minute.').textContent).toBe('Collecting data — check back in a minute.');
    expect(oopsBox(null)).toBeNull();
  });
});
