// Entry point. Informational only: this script never clicks, travels, buys or
// sells, and never requests torn.com pages itself.

import { createPrefsStore, gmStorage } from './storage/prefs.js';
import { MockStockProvider } from './services/mockStockProvider.js';
import { createApiClient, gmTransport } from './services/apiClient.js';
import { mountPanel } from './ui/panel.js';

/* global __API_BASE__ */

function start() {
  if (window.top !== window.self) return; // don't mount inside Torn's iframes
  if (document.getElementById('tfsfa-root')) return; // guard against double-injection
  const prefs = createPrefsStore(gmStorage());
  const api = createApiClient({ baseUrl: __API_BASE__, transport: gmTransport(), getToken: prefs.getToken });
  mountPanel({ prefs, provider: new MockStockProvider(), api });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
