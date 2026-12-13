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

let twseCache = null;
const twseAll = async () => (twseCache ??= await getJson('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL'));

/** First present field among several possible names (the TPEx API has used different names over time). */
const pick = (r, ...keys) => {
  for (const k of keys) if (r[k] !== undefined && r[k] !== '') return r[k];
  return undefined;
};

/** Stocks (4 digits) and ETFs (00…); warrants and other 6-digit derivatives are left out. */
const twKeep = (code) => /^\d{4}[A-Z]?$/.test(code) || /^00\d{2,4}[A-Z]?$/.test(code);

/** Every listed (TWSE) and OTC (TPEx) stock and ETF, for the watchlist search. */
async function taiwanAll() {
  const rows = [];
  let asOf = '';
  for (const r of await twseAll()) {
    const close = num(r.ClosingPrice);
    const change = num(r.Change);
    if (close === null || !twKeep(r.Code)) continue;
    asOf = rocDate(r.Date);
    rows.push([r.Code, r.Name, num(r.OpeningPrice), close, change !== null ? +(close - change).toFixed(2) : null, num(r.TradeVolume), 'TWSE']);
  }
  try {
    const otc = await getJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes');
    if (otc.length) console.log('TPEx fields:', Object.keys(otc[0]).join(', '));
    for (const r of otc) {
      const code = pick(r, 'SecuritiesCompanyCode', 'Code', 'CompanyCode');
      const close = num(pick(r, 'Close', 'ClosingPrice'));
      const change = num(pick(r, 'Change', 'PriceChange'));
      if (!code || close === null || !twKeep(code)) continue;
      rows.push([code, pick(r, 'CompanyName', 'Name', 'CompanyAbbreviation') ?? '', num(pick(r, 'Open', 'OpeningPrice')), close, change !== null ? +(close - change).toFixed(2) : null, num(pick(r, 'TradingShares', 'TradeVolume', 'Volume')), 'TPEx']);
    }
  } catch (e) {
    // Keep yesterday's OTC rows rather than dropping two thirds of the Taiwan list.
    try {
      const old = JSON.parse(await readFile(new URL('../data/tw_all.json', import.meta.url), 'utf8'));
      const kept = old.rows.filter((r) => r[6] === 'TPEx');
      rows.push(...kept);
      console.warn(String(e), `— Taiwan OTC (TPEx) failed, kept ${kept.length} previous rows`);
    } catch {
      console.warn(String(e), '— Taiwan OTC (TPEx) skipped');
    }
  }
  if (rows.length < 500) throw new Error(`Taiwan all: only ${rows.length} rows`);
  return { asOf, currency: 'TWD', source: 'TWSE OpenAPI STOCK_DAY_ALL + TPEx OpenAPI', columns: ['code', 'name', 'open', 'close', 'prev', 'volume', 'board'], rows };
}

async function taiwan50() {
  const cfg = JSON.parse(await readFile(new URL('../data/tw50.json', import.meta.url), 'utf8'));
  let members = cfg.members;
  const today = new Date().toISOString().slice(0, 10);
  if (cfg.pending && today >= cfg.pending.from) {
    members = members.filter((m) => !cfg.pending.remove.includes(m.code)).concat(cfg.pending.add);
  }
  const all = await twseAll();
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

/** Last two trading days of grouped daily bars for every US ticker. */
let usDaysCache = null;
async function usDays(key) {
  if (usDaysCache) return usDaysCache;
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
  if (!days.length) throw new Error('US: no trading day found');
  return (usDaysCache = days);
}

async function sp500(key) {
  const res = await fetch('https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv');
  if (!res.ok) throw new Error(`S&P 500 list: HTTP ${res.status}`);
  const [head, ...lines] = (await res.text()).trim().split('\n');
  const cols = csvLine(head);
  const members = lines.map(csvLine).map((r) => ({ code: r[cols.indexOf('Symbol')], name: r[cols.indexOf('Security')], sector: r[cols.indexOf('GICS Sector')] }));

  const [last, prev] = await usDays(key);
  const rows = [];
  for (const m of members) {
    const b = last.bars.get(m.code);
    if (!b) continue;
    rows.push({ code: m.code, name: m.name, sector: m.sector, open: b.o, high: b.h, low: b.l, close: b.c, prev: prev?.bars.get(m.code)?.c ?? null, volume: b.v });
  }
  if (rows.length < 400) throw new Error(`S&P 500: only ${rows.length} rows matched`);
  return { asOf: last.iso, currency: 'USD', source: 'Massive grouped daily bars; list: datasets/s-and-p-500-companies', rows };
}

/** Names and types of active US stocks and ETFs, refreshed weekly (paged reference API, 5 calls a minute). */
async function usNames(key) {
  const file = new URL('../data/us_names.json', import.meta.url);
  let cached = null;
  try {
    cached = JSON.parse(await readFile(file, 'utf8'));
  } catch {}
  if (cached && Date.now() - Date.parse(cached.updatedAt) < 7 * 86_400_000) return cached.names;
  const names = {};
  let url = `https://api.massive.com/v3/reference/tickers?market=stocks&active=true&limit=1000&apiKey=${key}`;
  for (let page = 0; url && page < 20; page++) {
    await sleep(13_000); // stay under 5 calls a minute after the price calls
    const j = await getJson(url);
    for (const t of j.results ?? []) if (['CS', 'ETF', 'ADRC'].includes(t.type)) names[t.ticker] = [t.name, t.type];
    url = j.next_url ? `${j.next_url}&apiKey=${key}` : null;
  }
  if (Object.keys(names).length < 3000) throw new Error(`US names: only ${Object.keys(names).length}`);
  await writeFile(file, JSON.stringify({ updatedAt: new Date().toISOString(), names }));
  return names;
}

/** Every US stock and ETF with a name, for the watchlist search. */
async function usAll(key) {
  const [last, prev] = await usDays(key);
  const names = await usNames(key).catch((e) => {
    console.warn(String(e), '— US names unavailable');
    return null;
  });
  const rows = [];
  for (const [code, b] of last.bars) {
    const n = names?.[code];
    if (names && (!n || !['CS', 'ETF', 'ADRC'].includes(n[1]))) continue; // stocks, ETFs and ADRs only
    rows.push([code, n?.[0] ?? '', b.o, b.c, prev?.bars.get(code)?.c ?? null, Math.round(b.v), n?.[1] ?? '']);
  }
  return { asOf: last.iso, currency: 'USD', source: 'Massive grouped daily bars and ticker reference', columns: ['code', 'name', 'open', 'close', 'prev', 'volume', 'type'], rows };
}

async function writeAll(name, data) {
  await writeFile(new URL(`../data/${name}.json`, import.meta.url), JSON.stringify(data));
  console.log(name, data.rows.length, data.asOf);
}

/** Top 100 crypto assets by market cap from CoinGecko's keyless public API (one call; attribution required). */
async function crypto() {
  const j = await getJson('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&price_change_percentage=24h');
  const rows = j.map((c) => [c.symbol.toUpperCase(), c.name, c.current_price, c.price_change_percentage_24h, c.market_cap, c.total_volume, c.id, c.market_cap_rank]);
  if (rows.length < 50) throw new Error(`crypto: only ${rows.length} rows`);
  return { asOf: new Date().toISOString(), currency: 'USD', source: 'CoinGecko', columns: ['symbol', 'name', 'price', 'change24h', 'marketCap', 'volume', 'id', 'rank'], rows };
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
try {
  await writeAll('crypto', await crypto());
} catch (e) {
  console.warn(String(e), '— keeping previous crypto');
}
try {
  await writeAll('tw_all', await taiwanAll());
} catch (e) {
  console.warn(String(e), '— keeping previous tw_all');
}
if (process.env.MASSIVE_API_KEY) {
  try {
    out.indexes.sp500 = await sp500(process.env.MASSIVE_API_KEY);
    console.log('S&P 500:', out.indexes.sp500.rows.length, out.indexes.sp500.asOf);
  } catch (e) {
    console.warn(String(e), '— keeping previous S&P 500');
  }
  try {
    await writeAll('us_all', await usAll(process.env.MASSIVE_API_KEY));
  } catch (e) {
    console.warn(String(e), '— keeping previous us_all');
  }
} else console.warn('MASSIVE_API_KEY not set — skipping S&P 500 (add it under Settings → Secrets → Actions)');

out.updatedAt = new Date().toISOString();
await writeFile(OUT, JSON.stringify(out));
