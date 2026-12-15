#!/usr/bin/env node
/**
 * Builds data/feed.json for the app (Node 20+).
 *   FRED_API_KEY=xxxx node scripts/update-data.mjs
 *
 * - FRED (free key: https://fred.stlouisfed.org/docs/api/api_key.html): GS10, GS2, GS20, FEDFUNDS monthly from 2000,
 *   plus the latest daily DGS10 / DGS2 / DGS20 for the watchlist.
 * - HKMA open API: overnight and 1-month HIBOR (no key needed).
 * - data/manual.json: values with no free official API (CME FedWatch odds, dot plot, HSBC prime, DXY; core PCE and unemployment are fallbacks only).
 *
 * Run daily by .github/workflows/update-data.yml; point EXPO_PUBLIC_DATA_URL at the published feed.json.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const KEY = process.env.FRED_API_KEY;
if (!KEY) {
  console.error('Set FRED_API_KEY');
  process.exit(1);
}

async function fred(id, params = {}) {
  const q = new URLSearchParams({ series_id: id, api_key: KEY, file_type: 'json', ...params });
  const res = await fetch(`https://api.stlouisfed.org/fred/series/observations?${q}`);
  if (!res.ok) throw new Error(`FRED ${id}: ${res.status}`);
  const json = await res.json();
  return json.observations.filter((o) => o.value !== '.').map((o) => ({ date: o.date, value: Number(o.value) }));
}

async function monthly(id) {
  const obs = await fred(id, { observation_start: '2000-01-01', frequency: 'm' });
  return { start: obs[0].date.slice(0, 7), values: obs.map((o) => o.value), last: obs[obs.length - 1] };
}

async function latestDaily(id) {
  const obs = await fred(id, { sort_order: 'desc', limit: '30' });
  return { now: obs[0], prev: obs[1] ?? obs[0] }; // daily change vs the previous trading day
}

async function hibor() {
  // HKMA daily interbank liquidity figures (fields include hibor_overnight and hibor_fixing_1m).
  const url = 'https://api.hkma.gov.hk/public/market-data-and-statistics/daily-monetary-statistics/daily-figures-interbank-liquidity?pagesize=5&sortby=end_of_date&sortorder=desc';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HKMA: ${res.status}`);
  const rows = (await res.json()).result?.records ?? [];
  const [a, b] = rows;
  if (!a) throw new Error('HKMA: no records');
  return {
    hibor1m: { value: Number(a.hibor_fixing_1m), prev: b ? Number(b.hibor_fixing_1m) : undefined, prevLabel: '前一日', asOf: a.end_of_date, source: '金管局 API' },
    hiborON: { value: Number(a.hibor_overnight), prev: b ? Number(b.hibor_overnight) : undefined, prevLabel: '前一日', asOf: a.end_of_date, source: '金管局 API' },
  };
}

/** Latest spot gold and silver in US$ per ounce from gold-api.com (free, no key). */
async function metal(symbol) {
  const res = await fetch(`https://api.gold-api.com/price/${symbol}`);
  if (!res.ok) throw new Error(`gold-api ${symbol}: ${res.status}`);
  const j = await res.json();
  if (!(j.price > 0)) throw new Error(`gold-api ${symbol}: no price`);
  return { value: +j.price.toFixed(2), asOf: String(j.updatedAt).slice(0, 10) };
}

/** Previous run's feed, to give spot metals a day-on-day change (the API has no previous close). */
async function previousFeed() {
  try {
    return JSON.parse(await readFile(new URL('../data/feed.json', import.meta.url), 'utf8'));
  } catch {
    return null;
  }
}

/** Spot quote with change against the last run on an earlier date. */
function withPrev(id, now, old) {
  const w = old?.quotes?.[id];
  const was = w && String(w.source ?? '').startsWith('gold-api') ? w : undefined; // ignore old hand-entered values
  let prev;
  if (was && was.asOf && was.asOf < now.asOf) prev = was.value; // new day: yesterday's value becomes prev
  else if (was && was.asOf === now.asOf) prev = was.prev; // same day re-run: keep the earlier prev
  return { ...now, prev, prevLabel: '前一日', source: 'gold-api.com 現貨' };
}

/** Core PCE inflation (year-on-year, FRED PCEPILFE) and the unemployment rate (FRED UNRATE). Falls back to manual.json. */
async function autoMacro() {
  const [pce, ur] = await Promise.all([
    fred('PCEPILFE', { units: 'pc1', sort_order: 'desc', limit: '3' }),
    fred('UNRATE', { sort_order: 'desc', limit: '3' }),
  ]);
  return {
    corePce: +pce[0].value.toFixed(1),
    corePceMonth: pce[0].date.slice(0, 7),
    unemployment: ur[0].value,
    unemploymentMonth: ur[0].date.slice(0, 7),
    source: 'FRED PCEPILFE (y/y), UNRATE',
  };
}

const [y10, y2, ff, d10, d2] = await Promise.all([monthly('GS10'), monthly('GS2'), monthly('FEDFUNDS'), latestDaily('DGS10'), latestDaily('DGS2')]);
// 20-year Treasury (monthly GS20 for the chart, daily DGS20 for the watchlist). Optional: the feed still builds without it.
const [y20, d20] = await Promise.all([monthly('GS20'), latestDaily('DGS20')]).catch((e) => (console.warn(String(e), '— skipping 20-year'), [null, null]));
const dEffr = await latestDaily('EFFR').catch((e) => (console.warn(String(e), '— daily EFFR unavailable, using monthly'), null));
const old = await previousFeed();
const stocks = {};
for (const [id, series, name] of [['spx', 'SP500', 'FRED SP500'], ['ndq', 'NASDAQCOM', 'FRED NASDAQCOM'], ['dji', 'DJIA', 'FRED DJIA'], ['vix', 'VIXCLS', 'FRED VIXCLS']]) {
  try {
    const d = await latestDaily(series);
    stocks[id] = { value: d.now.value, prev: d.prev.value, prevLabel: '前一日', asOf: d.now.date, source: name };
  } catch (e) {
    console.warn(String(e), `— skipping ${id}`);
  }
}
const manual = JSON.parse(await readFile(new URL('../data/manual.json', import.meta.url), 'utf8'));

const quotes = {
  ust10: { value: d10.now.value, prev: d10.prev.value, prevLabel: '前一日', asOf: d10.now.date, source: 'FRED DGS10' },
  ...(d20 ? { ust20: { value: d20.now.value, prev: d20.prev.value, prevLabel: '前一日', asOf: d20.now.date, source: 'FRED DGS20' } } : {}),
  ust2: { value: d2.now.value, prev: d2.prev.value, prevLabel: '前一日', asOf: d2.now.date, source: 'FRED DGS2' },
  curve: { value: +(d10.now.value - d2.now.value).toFixed(2), prev: +(d10.prev.value - d2.prev.value).toFixed(2), prevLabel: '前一日', asOf: d10.now.date, source: '由 DGS10、DGS2 計算' },
  // Daily EFFR (New York Fed, via FRED) so it moves with each business day; monthly FEDFUNDS only if the daily series fails.
  effr: dEffr
    ? { value: dEffr.now.value, prev: dEffr.prev.value, prevLabel: '前一日', asOf: dEffr.now.date, source: 'FRED EFFR（紐約聯儲）' }
    : { value: ff.last.value, prev: ff.values[ff.values.length - 2], prevLabel: '上月', asOf: ff.last.date.slice(0, 7), source: 'FRED FEDFUNDS' },
  ...manual.quotes,
};
Object.assign(quotes, stocks);
for (const [id, sym] of [['gold', 'XAU'], ['silver', 'XAG']]) {
  try {
    quotes[id] = withPrev(id, await metal(sym), old);
  } catch (e) {
    console.warn(String(e), `— keeping ${quotes[id] ? 'manual' : 'no'} ${id}`);
  }
}
try {
  Object.assign(quotes, await hibor());
} catch (e) {
  console.warn(String(e), '— keeping last HIBOR');
  for (const id of ['hibor1m', 'hiborON']) if (old?.quotes?.[id]) quotes[id] = old.quotes[id];
}

// Exchange rates for the app's portfolio totals (FRED H.10, published weekly, so about a week behind).
const fx = {};
for (const [id, series] of [['usdtwd', 'DEXTAUS'], ['usdhkd', 'DEXHKUS'], ['usdcny', 'DEXCHUS']]) {
  try {
    const d = await latestDaily(series);
    fx[id] = { value: d.now.value, asOf: d.now.date, source: `FRED ${series}` };
  } catch (e) {
    console.warn(String(e), `— keeping previous ${id}`);
    if (old?.fx?.[id]) fx[id] = old.fx[id];
  }
}

const feed = {
  updatedAt: new Date().toISOString().slice(0, 10),
  series: { y10: { start: y10.start, values: y10.values }, y2: { start: y2.start, values: y2.values }, ff: { start: ff.start, values: ff.values }, ...(y20 ? { y20: { start: y20.start, values: y20.values } } : {}) },
  quotes,
  fedwatch: manual.fedwatch,
  fx,
  macro: { ...manual.macro, ...(await autoMacro().catch((e) => (console.warn(String(e), '— using manual macro'), {}))) },
};
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/feed.json', import.meta.url), JSON.stringify(feed));
console.log('feed.json written', feed.updatedAt, Object.keys(quotes).length, 'quotes');
