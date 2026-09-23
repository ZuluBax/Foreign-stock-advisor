// Entry point. Informational only: this script never clicks, travels, buys or sells, and
// never requests torn.com pages itself — it only talks to our own Worker.

import { createPrefsStore, gmStorage } from './storage/prefs.js';
import { createApiClient, gmTransport } from './services/apiClient.js';
import { createStockService } from './services/stockService.js';
import { mountPanel } from './ui/panel.js';
import { createAlerter, CHECK_EVERY_MS } from './services/alerts.js';
import { flightMinutesFor, getDestination } from './config/destinations.js';

/* global __API_BASE__ */

function start() {
  if (window.top !== window.self) return; // don't mount inside Torn's iframes
  if (document.getElementById('tfsfa-root')) return; // guard against double-injection
  const prefs = createPrefsStore(gmStorage());
  const api = createApiClient({ baseUrl: __API_BASE__, transport: gmTransport(), getToken: prefs.getToken });
  const stock = createStockService({ api });
  mountPanel({ prefs, stock, api });

  /* global GM_notification */
  const notify = (title, text) => {
    try {
      GM_notification({ title, text, timeout: 15_000 });
    } catch {
      // Notifications unavailable in this userscript manager: the panel still shows everything.
    }
  };
  const alerter = createAlerter({ stock, prefs, storage: gmStorage(), notify, flightMinutesFor, getDestination });
  setInterval(() => alerter.check().catch(() => {}), CHECK_EVERY_MS);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
