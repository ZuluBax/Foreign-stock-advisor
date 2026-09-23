// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mountPanel } from '../src/ui/panel.js';
import { createPrefsStore } from '../src/storage/prefs.js';
import { MockStockProvider } from '../src/services/mockStockProvider.js';

// Shadow root is closed in production; open it here so tests can inspect it.
const realAttach = Element.prototype.attachShadow;
let lastShadow;
Element.prototype.attachShadow = function (opts) {
  lastShadow = realAttach.call(this, { ...opts, mode: 'open' });
  return lastShadow;
};
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

function memStorage() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v), del: (k) => m.delete(k) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('panel', () => {
  let prefs;
  beforeEach(() => {
    document.body.innerHTML = '';
    prefs = createPrefsStore(memStorage());
  });

  it('renders mock Xanax/Japan data with a DEMO badge', async () => {
    const now = () => Date.UTC(2026, 8, 23, 10, 46, 21);
    mountPanel({ prefs, provider: new MockStockProvider(now), api: null, now });
    await flush();
    const text = lastShadow.textContent;
    expect(text).toContain('Xanax');
    expect(text).toContain('Japan');
    expect(text).toContain('10:43:21 TCT');
    expect(text).toContain('SOLD OUT');
    expect(text).toContain('3h 45m');
    expect(lastShadow.querySelector('.badge').classList.contains('hidden')).toBe(false);
  });

  it('shows "no data" rather than inventing values for unsupported pairs', async () => {
    prefs.update({ destinationId: 'can' });
    mountPanel({ prefs, provider: new MockStockProvider(), api: null });
    await flush();
    expect(lastShadow.textContent).toContain('No data yet');
    expect(lastShadow.querySelector('.badge').classList.contains('hidden')).toBe(true);
  });

  it('closes to a launcher and reopens, persisting state', async () => {
    mountPanel({ prefs, provider: new MockStockProvider(), api: null });
    await flush();
    lastShadow.querySelector('[aria-label="Close"]').click();
    expect(prefs.load().panel.closed).toBe(true);
    expect(lastShadow.querySelector('.panel').classList.contains('hidden')).toBe(true);
    lastShadow.querySelector('.launcher').click();
    expect(prefs.load().panel.closed).toBe(false);
  });

  it('minimise toggles the body and is remembered', async () => {
    mountPanel({ prefs, provider: new MockStockProvider(), api: null });
    await flush();
    lastShadow.querySelector('[aria-label="Minimise"]').click();
    expect(prefs.load().panel.minimised).toBe(true);
    expect(lastShadow.querySelector('.body').classList.contains('hidden')).toBe(true);
  });

  it('rejects a malformed API key without calling the server', async () => {
    const api = { validateKey: vi.fn(), me: vi.fn() };
    mountPanel({ prefs, provider: new MockStockProvider(), api });
    await flush();
    lastShadow.querySelector('input[type=password]').value = 'short';
    [...lastShadow.querySelectorAll('button')].find((b) => b.textContent === 'Sign in').click();
    await flush();
    expect(api.validateKey).not.toHaveBeenCalled();
    expect(lastShadow.textContent).toContain('16 letters/numbers');
    expect(lastShadow.textContent).not.toContain('null');
  });

  it('never renders the literal text "null" and keeps the account section open across re-renders', async () => {
    const api = { validateKey: vi.fn(), me: vi.fn() };
    mountPanel({ prefs, provider: new MockStockProvider(), api });
    await flush();
    expect(lastShadow.textContent).not.toContain('null');
    const details = [...lastShadow.querySelectorAll('details')].find((d) => d.textContent.includes('Account'));
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    lastShadow.querySelector('input[type=password]').value = 'bad';
    [...lastShadow.querySelectorAll('button')].find((b) => b.textContent === 'Sign in').click();
    await flush();
    const again = [...lastShadow.querySelectorAll('details')].find((d) => d.textContent.includes('Account'));
    expect(again.open).toBe(true);
  });

  it('signs in, stores only the session token, and shows the user', async () => {
    const api = {
      validateKey: vi.fn(async () => ({ token: 'sess', user: { tornUserId: 123, subscriptionStatus: 'free' } })),
      me: vi.fn(),
    };
    mountPanel({ prefs, provider: new MockStockProvider(), api });
    await flush();
    lastShadow.querySelector('input[type=password]').value = 'ABCDEFGH12345678';
    [...lastShadow.querySelectorAll('button')].find((b) => b.textContent === 'Sign in').click();
    await flush();
    expect(api.validateKey).toHaveBeenCalledWith('ABCDEFGH12345678');
    expect(prefs.getToken()).toBe('sess');
    expect(lastShadow.textContent).toContain('Signed in as 123');
  });
});
