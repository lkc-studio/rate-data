#!/usr/bin/env node
/**
 * Builds data/feed.json for the app (Node 20+).
 *   FRED_API_KEY=xxxx node scripts/update-data.mjs
 *
 * - FRED (free key: https://fred.stlouisfed.org/docs/api/api_key.html): GS10, GS2, FEDFUNDS monthly from 2000,
 *   plus the latest daily DGS10 / DGS2 for the watchlist.
 * - HKMA open API: overnight and 1-month HIBOR (no key needed).
 * - data/manual.json: values with no free official API (CME FedWatch odds, dot plot, HSBC prime, gold, DXY).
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
  return { now: obs[0], prev: obs.find((o) => o.date.slice(0, 7) !== obs[0].date.slice(0, 7)) ?? obs[obs.length - 1] };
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

const [y10, y2, ff, d10, d2] = await Promise.all([monthly('GS10'), monthly('GS2'), monthly('FEDFUNDS'), latestDaily('DGS10'), latestDaily('DGS2')]);
const manual = JSON.parse(await readFile(new URL('../data/manual.json', import.meta.url), 'utf8'));

const quotes = {
  ust10: { value: d10.now.value, prev: d10.prev.value, prevLabel: '上月', asOf: d10.now.date, source: 'FRED DGS10' },
  ust2: { value: d2.now.value, prev: d2.prev.value, prevLabel: '上月', asOf: d2.now.date, source: 'FRED DGS2' },
  curve: { value: +(d10.now.value - d2.now.value).toFixed(2), prev: +(d10.prev.value - d2.prev.value).toFixed(2), prevLabel: '上月', asOf: d10.now.date, source: '由 DGS10、DGS2 計算' },
  effr: { value: ff.last.value, prev: ff.values[ff.values.length - 2], prevLabel: '上月', asOf: ff.last.date.slice(0, 7), source: 'FRED FEDFUNDS' },
  ...manual.quotes,
};
try {
  Object.assign(quotes, await hibor());
} catch (e) {
  console.warn(String(e), '— keeping manual HIBOR');
}

const feed = {
  updatedAt: new Date().toISOString().slice(0, 10),
  series: { y10: { start: y10.start, values: y10.values }, y2: { start: y2.start, values: y2.values }, ff: { start: ff.start, values: ff.values } },
  quotes,
  fedwatch: manual.fedwatch,
  macro: manual.macro,
};
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/feed.json', import.meta.url), JSON.stringify(feed));
console.log('feed.json written', feed.updatedAt, Object.keys(quotes).length, 'quotes');
