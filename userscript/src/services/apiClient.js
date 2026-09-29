// Talks to OUR Worker only — never to torn.com. GM_xmlhttpRequest is used
// because the Worker is cross-origin from torn.com; it also keeps the session
// token out of any page-visible fetch/XHR hooks Torn might run.

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function gmTransport() {
  /* global GM_xmlhttpRequest */
  return ({ method, url, headers, body, timeoutMs }) =>
    new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url,
        headers,
        data: body,
        timeout: timeoutMs,
        onload: (r) => resolve({ status: r.status, text: r.responseText }),
        onerror: () => reject(new ApiError('Network error', 0, 'network')),
        ontimeout: () => reject(new ApiError('Request timed out', 0, 'timeout')),
      });
    });
}

export function createApiClient({ baseUrl, transport, getToken, timeoutMs = 10_000 }) {
  if (!baseUrl) throw new Error('baseUrl required');

  async function request(method, path, payload, { auth = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    const token = getToken();
    if (auth === true && !token) throw new ApiError('Not signed in', 401, 'no_token');
    // 'optional': send the token when we have one (Premium features), work without it otherwise.
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    const res = await transport({
      method,
      url: baseUrl.replace(/\/$/, '') + path,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      timeoutMs,
    });
    let json = null;
    try {
      json = res.text ? JSON.parse(res.text) : null;
    } catch {
      throw new ApiError('Bad response from server', res.status, 'bad_json');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new ApiError(json?.error?.message ?? `HTTP ${res.status}`, res.status, json?.error?.code ?? 'http');
    }
    return json;
  }

  return {
    health: () => request('GET', '/api/health'),
    config: () => request('GET', '/api/config'),
    /** Exchanges a Torn API key for a session token. The key itself is not stored client-side. */
    validateKey: (apiKey) => request('POST', '/api/auth/validate', { apiKey }),
    me: () => request('GET', '/api/user', undefined, { auth: true }),
    /** Admins only (server-checked). */
    adminSummary: () => request('GET', '/api/admin/summary', undefined, { auth: true }),
    /** Testers only (server-checked): switch own plan between 'free' and 'premium'. */
    setTesterPlan: (plan) => request('POST', '/api/tester/plan', { plan }, { auth: true }),
    /** Every country's shelves in one call, or one country when given. */
    // fresh: a one-off t= makes the URL unique, so no browser or userscript-manager cache can answer.
    stock: (country, { fresh = false } = {}) => {
      const q = [country ? `country=${encodeURIComponent(country)}` : null, fresh ? `t=${Date.now()}` : null].filter(Boolean).join('&');
      return request('GET', `/api/stock${q ? `?${q}` : ''}`);
    },
    item: (country, itemId, { lite = false } = {}) =>
      request('GET', `/api/item?country=${encodeURIComponent(country)}&item=${encodeURIComponent(itemId)}${lite ? '&lite=1' : ''}`, undefined, { auth: 'optional' }),
    /** Premium: restock predictions for every empty shelf, for the Best trips list. */
    predictions: () => request('GET', '/api/predictions', undefined, { auth: true }),
    /** Every shelf's recent stock lives + last restock (public), for Best trips' landing chance. */
    shelfLives: () => request('GET', '/api/shelf-lives'),
    /** A landing abroad (only when the player's "share trip reports" switch is on). */
    reportTrip: (report) => request('POST', '/api/trips', report, { auth: true }),
    /** A restock seen live on the open shop page (same switch as trip reports). */
    reportSighting: (sighting) => request('POST', '/api/sightings', sighting, { auth: true }),
    /** Whole-site accuracy of every model (public). */
    accuracy: () => request('GET', '/api/accuracy'),
  };
}
