#!/usr/bin/env node
/**
 * Builds data/stocks.json: end-of-day quotes for index constituents (Node 20+).
 *   MASSIVE_API_KEY=xxxx node scripts/update-stocks.mjs
 *
 * - Taiwan 50: Taiwan Stock Exchange open API (STOCK_DAY_ALL, free, no key). Members from data/tw50.json.
 * - S&P 500: members from github.com/datasets/s-and-p-500-companies; prices from Massive (formerly Polygon.io)
 *   grouped daily bars. The free Basic plan gives a trading day after midnight New York time and allows
 *   5 calls a minute. Skipped if MASSIVE_API_KEY is not set.
 * A market that fails keeps its previous data, so one bad source never empties the file.
 */
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../data/stocks.json', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (s) => {
  const v = Number(String(s ?? '').replace(/,/g, ''));
  return Number.isFinite(v) ? v : null;
};

async function getJson(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}`);
  return res.json();
}

/** "1151211" (ROC year 115) → "2026-12-11". */
const rocDate = (s) => `${Number(s.slice(0, 3)) + 1911}-${s.slice(3, 5)}-${s.slice(5, 7)}`;

async function taiwan50() {
  const cfg = JSON.parse(await readFile(new URL('../data/tw50.json', import.meta.url), 'utf8'));
  let members = cfg.members;
  const today = new Date().toISOString().slice(0, 10);
  if (cfg.pending && today >= cfg.pending.from) {
    members = members.filter((m) => !cfg.pending.remove.includes(m.code)).concat(cfg.pending.add);
  }
  const all = await getJson('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL');
  const byCode = new Map(all.map((r) => [r.Code, r]));
  const rows = [];
  let asOf = '';
  for (const m of members) {
    const r = byCode.get(m.code);
    if (!r) continue;
    const close = num(r.ClosingPrice);
    const change = num(r.Change);
    asOf = rocDate(r.Date);
    rows.push({
      code: m.code,
      name: m.name,
      open: num(r.OpeningPrice),
      high: num(r.HighestPrice),
      low: num(r.LowestPrice),
      close,
      prev: close !== null && change !== null ? +(close - change).toFixed(2) : null,
      volume: num(r.TradeVolume),
    });
  }
  if (rows.length < 40) throw new Error(`Taiwan 50: only ${rows.length} rows matched`);
  return { asOf, currency: 'TWD', source: 'TWSE OpenAPI STOCK_DAY_ALL', rows };
}

/** Parse a CSV line with quoted fields. */
function csvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

async function sp500(key) {
  const res = await fetch('https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv');
  if (!res.ok) throw new Error(`S&P 500 list: HTTP ${res.status}`);
  const [head, ...lines] = (await res.text()).trim().split('\n');
  const cols = csvLine(head);
  const members = lines.map(csvLine).map((r) => ({ code: r[cols.indexOf('Symbol')], name: r[cols.indexOf('Security')], sector: r[cols.indexOf('GICS Sector')] }));

  // Walk back from yesterday until two trading days with data are found (weekends and holidays return no rows).
  const days = [];
  const d = new Date();
  for (let i = 0; i < 8 && days.length < 2; i++) {
    d.setUTCDate(d.getUTCDate() - 1);
    const iso = d.toISOString().slice(0, 10);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    if (days.length || i) await sleep(13_000); // free plan: 5 calls a minute
    const path = `/v2/aggs/grouped/locale/us/market/stocks/${iso}?adjusted=true&apiKey=${key}`;
    // Massive kept the old Polygon host working; try the new host first.
    const j = await getJson(`https://api.massive.com${path}`)
      .catch(() => getJson(`https://api.polygon.io${path}`))
      .catch((e) => {
        console.warn(String(e), iso);
        return null;
      });
    if (j?.results?.length) days.push({ iso, bars: new Map(j.results.map((b) => [b.T, b])) });
  }
  if (!days.length) throw new Error('S&P 500: no trading day found');
  const [last, prev] = days;
  const rows = [];
  for (const m of members) {
    const b = last.bars.get(m.code);
    if (!b) continue;
    rows.push({ code: m.code, name: m.name, sector: m.sector, open: b.o, high: b.h, low: b.l, close: b.c, prev: prev?.bars.get(m.code)?.c ?? null, volume: b.v });
  }
  if (rows.length < 400) throw new Error(`S&P 500: only ${rows.length} rows matched`);
  return { asOf: last.iso, currency: 'USD', source: 'Massive grouped daily bars; list: datasets/s-and-p-500-companies', rows };
}

let out = { indexes: {} };
try {
  out = JSON.parse(await readFile(OUT, 'utf8'));
} catch {}

try {
  out.indexes.tw50 = await taiwan50();
  console.log('Taiwan 50:', out.indexes.tw50.rows.length, out.indexes.tw50.asOf);
} catch (e) {
  console.warn(String(e), '— keeping previous Taiwan 50');
}
if (process.env.MASSIVE_API_KEY) {
  try {
    out.indexes.sp500 = await sp500(process.env.MASSIVE_API_KEY);
    console.log('S&P 500:', out.indexes.sp500.rows.length, out.indexes.sp500.asOf);
  } catch (e) {
    console.warn(String(e), '— keeping previous S&P 500');
  }
} else console.warn('MASSIVE_API_KEY not set — skipping S&P 500 (add it under Settings → Secrets → Actions)');

out.updatedAt = new Date().toISOString();
await writeFile(OUT, JSON.stringify(out));
