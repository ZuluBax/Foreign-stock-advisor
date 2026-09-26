// @vitest-environment happy-dom
// Fixtures copy the structure observed on the live Torn pages (docs/torn-pages.md), including
// TornTools' extra cells, which must be ignored. Class hashes are deliberately different from the
// live ones: the parser must only rely on prefixes.
import { describe, it, expect, beforeEach } from 'vitest';
import { parseAbroadShop, parseFlight, parseDuration, parseTravelAgency, parseDestinationCities } from '../src/torn/pages.js';
import { createTripLog } from '../src/services/tripLog.js';

function shopRow(id, name, price, stock) {
  return `<li><div class="row___Q1">
    <div class="cell___x1 imageCell___y1" data-tt-content-type="x"></div>
    <div class="cell___x1 itemName___z9" data-tt-content-type="x"><button class="itemNameButton___a1">${name}</button></div>
    <div class="cell___x1 tabletColD___d4"><div class="availableSpace___s"></div><span class="neededSpace___n" aria-hidden="true">${price}</span><span class="displayPrice___p">${price}</span></div>
    <div class="cell___x1" data-tt-value="14250" data-tt-content-type="profit">+$14,250</div>
    <div class="cell___x1 tabletColC___c3"><span class="srOnly___q">stock</span>${stock}</div>
    <form id="item-${id}-form" class="cell___x1 tabletHide___h"><div class="amountFieldWrapper___w"></div></form>
    <div class="cell___x1 buyCell___b"><button>Buy</button></div>
  </div></li>`;
}

const shopPage = (country = 'Switzerland', purchased = 0, cap = 28) => `
  <div id="travel-root">
    <h4 class="title___t1">${country}</h4>
    <div>You are in ${country} and have $0. You have purchased ${purchased} / ${cap} items so far.</div>
    <div class="tt-abroad-filter">Abroad Item Filter</div>
    <div class="shops___s1"><div class="shopHeader___h1">General Store</div><div class="stockTableWrapper___w1"><ul>
      ${shopRow(273, 'Chamois Plushie', '$400', '0')}
      ${shopRow(272, 'Edelweiss', '$900', '5,273')}
      ${shopRow(435, 'Dozen White Roses', '$950,000,000', '1')}
    </ul></div></div>
  </div>`;

const flightPage = `
  <div id="travel-root">
    <h4 class="title___t1">Traveling</h4>
    <div class="viewport___v"><section class="flightProgressSection___f">
      <div class="progressTextLineBreaker___l"><span>Zurich to Torn.</span></div>
      <span>Remaining Flight Time - <time datetime="1h 58m 16s">01:58:16</time></span>
      <div class="tt-landing-time"><span class="description">Landing at 20:28:11.</span></div>
    </section></div>
  </div>`;

describe('abroad shop page', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('reads country, carry limit, and every item by Torn id (ignoring TornTools)', () => {
    document.body.innerHTML = shopPage();
    const shop = parseAbroadShop(document);
    expect(shop).toEqual({
      countryName: 'Switzerland',
      purchased: 0,
      capacity: 28,
      items: [
        { id: 273, name: 'Chamois Plushie', qty: 0, price: 400 },
        { id: 272, name: 'Edelweiss', qty: 5273, price: 900 },
        { id: 435, name: 'Dozen White Roses', qty: 1, price: 950000000 },
      ],
    });
  });

  it('returns null on other pages (and on the in-flight page)', () => {
    document.body.innerHTML = '<div id="mainContainer">Home</div>';
    expect(parseAbroadShop(document)).toBeNull();
    document.body.innerHTML = flightPage;
    expect(parseAbroadShop(document)).toBeNull();
  });
});

describe('in-flight page', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('reads the route and time left from Torn, not the TornTools landing time', () => {
    document.body.innerHTML = flightPage;
    expect(parseFlight(document)).toEqual({ from: 'Zurich', to: 'Torn', remainingMs: (118 * 60 + 16) * 1000 });
  });

  it('parses Torn duration strings', () => {
    expect(parseDuration('1h 58m 16s')).toBe(7096000);
    expect(parseDuration('45m 3s')).toBe(2703000);
    expect(parseDuration('9s')).toBe(9000);
    expect(parseDuration('soon')).toBeNull();
    expect(parseDuration('')).toBeNull();
  });

  it('returns null on the shop page', () => {
    document.body.innerHTML = shopPage();
    expect(parseFlight(document)).toBeNull();
  });
});

describe('trip log (browser only)', () => {
  const mem = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v) }; };

  it('records a landing once, even if the shop page redraws or reloads', () => {
    document.body.innerHTML = shopPage();
    const clock = { t: 1_000_000 };
    const log = createTripLog(mem(), () => clock.t);
    expect(log.recordLanding(parseAbroadShop(document))).toBe(true);
    clock.t += 60_000;
    expect(log.recordLanding(parseAbroadShop(document))).toBe(false);
    const [e] = log.entries();
    expect(e).toMatchObject({ type: 'landed', countryId: 'swi', countryName: 'Switzerland', capacity: 28 });
    expect(e.items).toContainEqual([272, 5273, 900]);
  });

  it('records a flight once; arrival = now + time left', () => {
    document.body.innerHTML = flightPage;
    const clock = { t: 5_000_000 };
    const log = createTripLog(mem(), () => clock.t);
    expect(log.recordFlight(parseFlight(document))).toBe(true);
    clock.t += 10_000; // page redraw 10s later shows 10s less left: same flight
    expect(log.recordFlight({ ...parseFlight(document), remainingMs: parseFlight(document).remainingMs - 10_000 })).toBe(false);
    // countryId/method/departedAt are filled in by main.js when known (flight tracker); unknown here.
    expect(log.entries()).toEqual([{ type: 'flight', at: 5_000_000, from: 'Zurich', to: 'Torn', arrivalAt: 5_000_000 + 7096000, countryId: null, method: null, departedAt: null }]);
  });

  it('keeps at most 100 entries and can be cleared', () => {
    const log = createTripLog(mem(), () => Date.now());
    for (let i = 0; i < 120; i++) log.recordFlight({ from: 'A', to: `B${i}`, remainingMs: 60_000 });
    expect(log.entries()).toHaveLength(100);
    log.clear();
    expect(log.entries()).toEqual([]);
  });
});

describe('parseTravelAgency (structure seen live 2026-09-23)', () => {
  const agency = ({ type = 2, dest = 'Japan - Tokyo', time = '02:29', picked = true } = {}) => {
    document.body.innerHTML = `<div id="travel-root">
      <fieldset class="travelTypeSelector___f1">
        ${[1, 2, 3, 4].map((v) => `<label class="travelTypeRadioButton___m1${v === type ? ' checked___b1' : ''}"><input type="radio" name="travelType" value="${v}"${v === type ? ' checked' : ''}><span>${['', 'Standard', 'Airstrip', 'Private', 'Business'][v]}</span></label>`).join('')}
      </fieldset>
      ${['Mexico - Ciudad Juarez', 'Japan - Tokyo', 'South Africa - Johannesburg'].map((n) => `<input type="radio" class="destinationRadio___z1" aria-label="${n}"${picked && n === dest ? ' checked' : ''}>`).join('')}
      ${picked ? `<div class="flightDetailsGrid___k1"><span>${dest.split(' - ')[0]}</span><span> - ${dest.split(' - ')[1]}</span><span>Flight Time - </span><span>${time}</span><span>2 hours, and 29 minutes</span><span>Price - </span><span>No charge</span><button>TRAVEL</button></div>` : ''}
    </div>`;
    return document;
  };

  it('reads the flight type, destination and the real flight time Torn shows', () => {
    expect(parseTravelAgency(agency())).toEqual({ method: 'airstrip', countryName: 'Japan', minutes: 149 });
    expect(parseTravelAgency(agency({ type: 1, dest: 'South Africa - Johannesburg', time: '04:42' }))).toEqual({ method: 'standard', countryName: 'South Africa', minutes: 282 });
  });

  it('returns null until a destination is picked (Torn shows no time before that)', () => {
    expect(parseTravelAgency(agency({ picked: false }))).toBeNull();
  });

  it('lists every destination with its city, picked or not (for the flight tracker)', () => {
    expect(parseDestinationCities(agency({ picked: false }))).toEqual([
      { countryName: 'Mexico', city: 'Ciudad Juarez' },
      { countryName: 'Japan', city: 'Tokyo' },
      { countryName: 'South Africa', city: 'Johannesburg' },
    ]);
    document.body.innerHTML = '<div id="travel-root"><input type="radio" name="travelType" aria-label="Standard"></div>';
    expect(parseDestinationCities(document)).toEqual([]); // other radios with labels are ignored
  });
});
