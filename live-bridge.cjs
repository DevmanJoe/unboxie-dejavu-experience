/**
 * Unboxie · Deja Vu live availability bridge (demo only)
 *
 * Serves the demo page and exposes two JSON endpoints backed by a real,
 * persistent headless Edge session on dejavucinemas.com:
 *
 *   GET  /api/health
 *   POST /api/availability  { serviceId, date?, refresh? }
 *   POST /api/verify        { serviceId, date, time }
 *
 * The browser runs in the background and stays warm. Each availability call asks the venue's
 * own BookingPress endpoint for the requested month, refreshes the nonce when
 * it has gone stale, and returns the slots plus a receipt the demo can show.
 *
 * Run:  node live-bridge.cjs
 * Open: http://127.0.0.1:4180/
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const PORT = Number(process.env.PORT || 4180);
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const EDGE_USER_AGENT = process.env.EDGE_USER_AGENT || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0';
const ROOT = __dirname;
// Use a unique profile for every bridge process. Windows can reuse PIDs, and
// a previous headless Edge child may still be shutting down after the server
// exits; reusing a PID-only path can leave a stale SingletonLock behind.
const PROFILE = process.env.EDGE_PROFILE || path.join(
  process.env.TEMP || ROOT,
  `unboxie-edge-headless-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
);
const VENUE_URL = 'https://dejavucinemas.com/wuse-2/';

const SERVICES = {
  1: { id: 1, name: 'Basic Viewing', package: 'The Movie Treat', price: 46300, venue: 'Wuse 2' },
  33: { id: 33, name: "Couple's Birthday Escape", package: "Couple's Birthday Escape", price: 125775, venue: 'Wuse 2' },
  7: { id: 7, name: 'Premium Viewing', package: 'Premium Movie Night', price: 98700, venue: 'Wuse 2' },
  24: { id: 24, name: 'Weekday Watch & Save', package: 'Weekday Watch & Save', price: 21000, venue: 'Wuse 2' },
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const STATIC_FILES = new Set(['live-demo.html', 'admin-desk.html', 'IMG_6014.jpg', 'unboxie-logo.svg']);

let browser = null;
let page = null;
let launchPromise = null;
let queue = Promise.resolve();
const cache = new Map();
const CACHE_TTL_MS = 90 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function browserIsConnected(candidate) {
  if (!candidate) return false;
  const state = candidate.isConnected;
  if (typeof state === 'function') {
    try { return !!state.call(candidate); } catch (_error) { return false; }
  }
  if (typeof state === 'boolean') return state;
  if (typeof candidate.connected === 'boolean') return candidate.connected;
  // Older Puppeteer-compatible builds expose connectivity only through the
  // `disconnected` event. In that case, page.evaluate below is the live check.
  return true;
}

function clearBrowserSession() {
  browser = null;
  page = null;
  launchPromise = null;
}

async function launch() {
  if (launchPromise) return launchPromise;
  launchPromise = (async () => {
    const launchedBrowser = await puppeteer.launch({
      executablePath: EDGE,
      headless: 'new',
      timeout: 90000,
      dumpio: true,
      defaultViewport: { width: 1280, height: 900 },
      args: [
        '--disable-blink-features=AutomationControlled',
        '--disable-gpu',
        '--disable-features=Vulkan',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,900',
      ],
      userDataDir: PROFILE,
    });
    browser = launchedBrowser;
    page = await launchedBrowser.newPage();
    await page.setUserAgent(EDGE_USER_AGENT);
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
    page.on('error', (error) => console.error('[bridge] page crashed:', error.message));
    launchedBrowser.on('disconnected', () => {
      // A late exit from an older session must not clear a newer session.
      if (browser === launchedBrowser) clearBrowserSession();
    });
    await openVenue();
    if (!browserIsConnected(launchedBrowser)) {
      throw new Error('The background Edge session disconnected before the cinema page became ready.');
    }
    return page;
  })().catch((error) => {
    launchPromise = null;
    throw error;
  });
  return launchPromise;
}

async function openVenue() {
  await page.goto(VENUE_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  // Cloudflare's interstitial can take a few seconds to clear on a warm profile.
  try {
    await page.waitForFunction(
      () => !!(window.BookingPressFormV3 && window.BookingPressFormV3.instances && Object.keys(window.BookingPressFormV3.instances).length),
      { timeout: 45000, polling: 500 }
    );
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      title: document.title,
      url: location.href,
      text: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 180),
    })).catch(() => null);
    console.error('[bridge] BookingPress did not initialize:', diagnostic);
    const detail = diagnostic
      ? ` Page title: ${diagnostic.title || '(none)'}. Page text: ${diagnostic.text || '(empty)'}`
      : '';
    throw new Error(`Deja Vu BookingPress did not initialize in the background session.${detail}`);
  }
}

async function ensurePage() {
  if (!browser || !page || !browserIsConnected(browser)) {
    clearBrowserSession();
    await launch();
  }
  const ready = await page.evaluate(
    () => !!(window.BookingPressFormV3 && window.BookingPressFormV3.instances && Object.keys(window.BookingPressFormV3.instances).length)
  ).catch(() => false);
  if (!ready) await openVenue();
  return page;
}

/**
 * Run inside the venue page. Uses its own fetch so Origin, Referer, cookies
 * and the Cloudflare clearance are exactly what the real booking form uses.
 */
async function fetchTimeslots(serviceId, requestedDate) {
  return page.evaluate(async ({ id, requestedDate }) => {
    const g = window.BookingPressFormV3;
    const ids = g && g.instances ? Object.keys(g.instances) : [];
    if (!ids.length) return { error: 'no_bookingpress_instance' };
    const inst = g.instances[ids[0]];
    const cfg = inst.initialState;
    const st = inst.state;
    const root = String(cfg.rest.root || '').replace(/\/+$/, '');

    const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(requestedDate || ''))
      ? String(requestedDate)
      : st.config.today;
    const payload = () => ({
      service_id: id,
      category_id: 0,
      selected_date: selectedDate,
      bp_v3_nonce: cfg.nonces.formNonce,
      bp_v3_instance_token: cfg.nonces.instanceToken,
      instanceId: cfg.instanceId,
    });

    async function call() {
      const t0 = performance.now();
      const res = await fetch(root + '/timeslots', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-WP-Nonce': cfg.nonces.wpRestNonce },
        body: JSON.stringify(payload()),
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_error) { /* keep raw */ }
      return {
        status: res.status,
        ms: Math.round(performance.now() - t0),
        bytes: text.length,
        json,
      };
    }

    let result = await call();
    let refreshed = false;
    const code = result.json && (result.json.code || (result.json.error && result.json.error.code));
    if (result.status === 403 && code === 'bp_v3_invalid_form_nonce') {
      const refresh = await fetch(root + '/refresh-nonce', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceId: cfg.instanceId }),
      });
      const fresh = await refresh.json().catch(() => null);
      if (fresh && fresh.ok && fresh.data) {
        cfg.nonces.wpRestNonce = fresh.data.wp_rest_nonce || cfg.nonces.wpRestNonce;
        cfg.nonces.formNonce = fresh.data.form_nonce || cfg.nonces.formNonce;
        cfg.nonces.instanceToken = fresh.data.instanceToken || cfg.nonces.instanceToken;
        refreshed = true;
        result = await call();
      }
    }

    return {
      ...result,
      refreshed,
      today: st.config.today,
      selectedDate,
      instanceId: cfg.instanceId,
      root,
      request: payload(),
    };
  }, { id: serviceId, requestedDate });
}

function normalize(raw, serviceId) {
  const data = raw && raw.json && raw.json.ok ? raw.json.data : null;
  if (!data) {
    return {
      ok: false,
      code: (raw && raw.json && (raw.json.code || (raw.json.error && raw.json.error.code))) || 'source_error',
      message: (raw && raw.json && (raw.json.message || (raw.json.error && raw.json.error.message))) || 'The venue did not return availability.',
      httpStatus: raw && raw.status,
    };
  }
  const details = data.working_details || {};
  const days = Object.keys(details)
    .sort()
    .map((date) => {
      const slots = (details[date] || [])
        .filter((slot) => Number(slot.is_available) === 1 && Number(slot.remaining_capacity) > 0)
        .map((slot) => ({
          start: slot.start_time,
          end: slot.end_time,
          startLabel: slot.formatted_start_time,
          endLabel: slot.formatted_end_time,
          capacity: Number(slot.remaining_capacity),
          overnight: Number(slot.is_overnight) === 1,
        }));
      return { date, slots };
    })
    .filter((day) => day.slots.length);

  const service = SERVICES[serviceId] || { id: serviceId, name: `Service ${serviceId}`, venue: 'Wuse 2' };
  return {
    ok: true,
    source: {
      partner: 'Deja Vu Cinemas',
      venue: service.venue,
      url: VENUE_URL,
      endpoint: `${raw.root}/timeslots`,
      serviceId,
      serviceName: service.name,
      packageName: service.package,
      instanceId: raw.instanceId,
    },
    fetchedAt: new Date().toISOString(),
    today: raw.today,
    selectedDate: raw.selectedDate || raw.today,
    httpStatus: raw.status,
    latencyMs: raw.ms,
    bytes: raw.bytes,
    nonceRefreshed: !!raw.refreshed,
    request: {
      service_id: serviceId,
      category_id: 0,
      selected_date: raw.selectedDate || raw.today,
      bp_v3_nonce: '<form nonce>',
      bp_v3_instance_token: '<instance token>',
      instanceId: raw.instanceId,
    },
    response: {
      daysReturned: days.length,
      blockedDates: data.v_calendar_blocked_dates || [],
      maxAvailableDate: data.max_available_date || null,
      foundMonth: data.found_month || null,
    },
    days,
  };
}

function serial(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

async function getAvailability(serviceId, force, selectedDate) {
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(String(selectedDate || '')) ? String(selectedDate) : '';
  const month = validDate ? validDate.slice(0, 7) : 'current';
  const key = `${serviceId}:${month}`;
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ...hit.result, cached: true, cacheAgeMs: Date.now() - hit.at };
  }
  return serial(async () => {
    const current = cache.get(key);
    if (!force && current && Date.now() - current.at < CACHE_TTL_MS) {
      return { ...current.result, cached: true, cacheAgeMs: Date.now() - current.at };
    }
    await ensurePage();
    const raw = await fetchTimeslots(serviceId, validDate);
    const result = normalize(raw, serviceId);
    if (result.ok) cache.set(key, { at: Date.now(), result });
    return { ...result, cached: false, cacheAgeMs: 0 };
  });
}

function json(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error('Body too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (error) { reject(error); }
    });
    request.on('error', reject);
  });
}

function serveStatic(response, pathname) {
  let requested;
  try { requested = pathname === '/' ? 'live-demo.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
  catch (_error) { response.writeHead(400); response.end('bad path'); return; }
  if (!STATIC_FILES.has(requested) || path.basename(requested) !== requested) {
    response.writeHead(404); response.end('not found'); return;
  }
  const file = path.join(ROOT, requested);
  fs.readFile(file, (error, data) => {
    if (error) { response.writeHead(404); response.end('not found'); return; }
    response.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(data);
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname === '/api/health') {
      const connected = !!(page && browserIsConnected(browser));
      json(response, 200, {
        ok: true,
        bridge: 'running',
        browser: connected ? 'Headless Edge · connected' : 'Headless Edge · cold',
        venue: VENUE_URL,
        services: Object.values(SERVICES),
        time: new Date().toISOString(),
      });
      return;
    }

    if (url.pathname === '/api/availability' && request.method === 'POST') {
      const body = await readBody(request);
      const serviceId = Number(body.serviceId || 1);
      if (!SERVICES[serviceId]) {
        json(response, 400, { ok: false, code: 'unknown_service', message: 'Unknown Deja Vu service.' });
        return;
      }
      const selectedDate = String(body.date || '');
      if (selectedDate && !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
        json(response, 400, { ok: false, code: 'invalid_date', message: 'date must use YYYY-MM-DD.' });
        return;
      }
      const result = await getAvailability(serviceId, !!body.refresh, selectedDate);
      json(response, result.ok ? 200 : 502, result);
      return;
    }

    if (url.pathname === '/api/verify' && request.method === 'POST') {
      const body = await readBody(request);
      const serviceId = Number(body.serviceId || 1);
      const date = String(body.date || '');
      const time = String(body.time || '');
      if (!SERVICES[serviceId] || !date || !time) {
        json(response, 400, { ok: false, code: 'bad_request', message: 'serviceId, date and time are required.' });
        return;
      }
      const result = await getAvailability(serviceId, true, date);
      if (!result.ok) {
        json(response, 502, result);
        return;
      }
      const day = result.days.find((entry) => entry.date === date);
      const slot = day && day.slots.find((entry) => entry.start === time);
      const verdict = slot ? 'available' : 'gone';
      json(response, 200, {
        ...result,
        verdict,
        checkedDate: date,
        checkedTime: time,
        slot: slot || null,
        alternatives: day ? day.slots : [],
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      json(response, 404, { ok: false, code: 'not_found' });
      return;
    }

    serveStatic(response, url.pathname);
  } catch (error) {
    console.error('[bridge]', error);
    json(response, 500, {
      ok: false,
      code: 'bridge_error',
      message: error.message,
      checkedAt: new Date().toISOString(),
    });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Unboxie live availability demo`);
  console.log(`  http://127.0.0.1:${PORT}\n`);
  console.log(`  Warming the Deja Vu session in headless Edge...`);
  launch()
    .then(() => console.log('  Ready: live Deja Vu checks run in the background.\n'))
    .catch((error) => console.error('  Could not open the venue:', error.message, '\n'));
});

async function shutdown() {
  try { if (browser) await browser.close(); } catch (_error) { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
