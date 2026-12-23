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

const UA = { headers: { 'user-agent': 'Mozilla/5.0 (rate-data updater)', accept: 'application/json' } };
const taipeiToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

/**
 * Every listed (TWSE) quote, normalised. Prefers the exchange website's closing report (MI_INDEX),
 * which is out soon after the 13:30 close and includes the last bid and ask; falls back to the
 * OpenAPI file, which is only refreshed later in the afternoon.
 */
let twseCache = null;
let taiex = null;
async function twseAll() {
  if (twseCache) return twseCache;
  const d = taipeiToday();
  try {
    const j = await getJson(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${d.replace(/-/g, '')}&type=ALLBUT0999&response=json`, UA);
    const t = (j.tables ?? []).find((x) => (x.title ?? '').includes('每日收盤行情'));
    if (j.stat === 'OK' && t?.data?.length) {
      const f = (name) => t.fields.findIndex((x) => x.replace(/\s/g, '') === name);
      const ix = Object.fromEntries(['證券代號', '證券名稱', '成交股數', '開盤價', '最高價', '最低價', '收盤價', '漲跌(+/-)', '漲跌價差', '最後揭示買價', '最後揭示賣價'].map((k) => [k, f(k)]));
      if (Object.values(ix).some((i) => i < 0)) throw new Error('MI_INDEX fields changed');
      twseCache = t.data.map((r) => {
        const sign = /-/.test(String(r[ix['漲跌(+/-)']]).replace(/<[^>]*>/g, '').replace(/color:\s*\w+/g, '')) ? -1 : 1;
        const diff = num(r[ix['漲跌價差']]);
        return {
          Code: String(r[ix['證券代號']]).trim(), Name: String(r[ix['證券名稱']]).trim(), Date: d,
          Open: num(r[ix['開盤價']]), High: num(r[ix['最高價']]), Low: num(r[ix['最低價']]), Close: num(r[ix['收盤價']]),
          Change: diff === null ? null : sign * diff, Volume: num(r[ix['成交股數']]),
          Bid: num(r[ix['最後揭示買價']]), Ask: num(r[ix['最後揭示賣價']]),
        };
      });
      // TAIEX close from the same report (first price-index table).
      const ixt = (j.tables ?? []).find((x) => (x.title ?? '').includes('價格指數(臺灣證券交易所)'));
      const row = ixt?.data?.find((r) => String(r[0]).includes('發行量加權股價指數'));
      if (row) {
        const sign = /-/.test(String(row[2]).replace(/<[^>]*>/g, '').replace(/color:\s*\w+/g, '')) ? -1 : 1;
        taiex = { value: num(row[1]), change: num(row[3]) === null ? null : sign * num(row[3]), pct: num(row[4]), asOf: d, source: 'TWSE MI_INDEX' };
      }
      console.log('TWSE from MI_INDEX', d, twseCache.length, 'TAIEX', taiex?.value);
      return twseCache;
    }
    console.log('MI_INDEX not out yet for', d, j.stat);
  } catch (e) {
    console.warn('MI_INDEX:', String(e));
  }
  const all = await getJson('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL');
  twseCache = all.map((r) => ({
    Code: r.Code, Name: r.Name, Date: rocDate(r.Date), Open: num(r.OpeningPrice), High: num(r.HighestPrice), Low: num(r.LowestPrice),
    Close: num(r.ClosingPrice), Change: num(r.Change), Volume: num(r.TradeVolume), Bid: null, Ask: null,
  }));
  console.log('TWSE from OpenAPI', twseCache[0]?.Date, twseCache.length);
  return twseCache;
}

/** Every OTC (TPEx) quote, normalised: website closing report first (today, with bid/ask), then the OpenAPI file. */
async function tpexAll() {
  const d = taipeiToday();
  try {
    const j = await getJson(`https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=${d.replace(/-/g, '/')}&type=EW&response=json`, UA);
    const t = (j.tables ?? [])[0];
    if (t?.data?.length && String(j.date) === d.replace(/-/g, '')) {
      const f = (name) => t.fields.findIndex((x) => x.replace(/<br>.*$/, '').replace(/\s/g, '') === name);
      const ix = Object.fromEntries(['代號', '名稱', '收盤', '漲跌', '開盤', '最高', '最低', '成交股數', '最後買價', '最後賣價'].map((k) => [k, f(k)]));
      if (Object.values(ix).some((i) => i < 0)) throw new Error('TPEx fields changed: ' + t.fields.join('|'));
      const rows = t.data.map((r) => ({
        Code: String(r[ix['代號']]).trim(), Name: String(r[ix['名稱']]).trim(), Date: d,
        Open: num(r[ix['開盤']]), High: num(r[ix['最高']]), Low: num(r[ix['最低']]), Close: num(r[ix['收盤']]),
        Change: num(String(r[ix['漲跌']]).replace(/^\+/, '')), Volume: num(r[ix['成交股數']]),
        Bid: num(r[ix['最後買價']]), Ask: num(r[ix['最後賣價']]),
      }));
      console.log('TPEx from website', d, rows.length);
      return rows;
    }
    console.log('TPEx website not out yet for', d);
  } catch (e) {
    console.warn('TPEx website:', String(e));
  }
  const otc = await getJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes');
  return otc.map((r) => ({
    Code: pick(r, 'SecuritiesCompanyCode', 'Code', 'CompanyCode'), Name: pick(r, 'CompanyName', 'Name', 'CompanyAbbreviation') ?? '', Date: rocDate(r.Date),
    Open: num(pick(r, 'Open', 'OpeningPrice')), High: num(r.High), Low: num(r.Low), Close: num(pick(r, 'Close', 'ClosingPrice')),
    Change: num(pick(r, 'Change', 'PriceChange')), Volume: num(pick(r, 'TradingShares', 'TradeVolume', 'Volume')),
    Bid: num(r.LatestBidPrice), Ask: num(pick(r, 'LatesAskPrice', 'LatestAskPrice')),
  }));
}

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
  const row = (r, board) => {
    if (r.Close === null || !r.Code || !twKeep(r.Code)) return;
    rows.push([r.Code, r.Name, r.Open, r.Close, r.Change !== null ? +(r.Close - r.Change).toFixed(2) : null, r.Volume, board, r.Bid, r.Ask]);
  };
  for (const r of await twseAll()) {
    row(r, 'TWSE');
    asOf = r.Date;
  }
  try {
    for (const r of await tpexAll()) row(r, 'TPEx');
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
  return { asOf, currency: 'TWD', source: 'TWSE and TPEx daily closing reports (OpenAPI as fallback)', columns: ['code', 'name', 'open', 'close', 'prev', 'volume', 'board', 'bid', 'ask'], rows };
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
    const close = r.Close;
    asOf = r.Date;
    rows.push({
      code: m.code,
      name: m.name,
      open: r.Open,
      high: r.High,
      low: r.Low,
      close,
      prev: close !== null && r.Change !== null ? +(close - r.Change).toFixed(2) : null,
      volume: r.Volume,
      bid: r.Bid,
      ask: r.Ask,
    });
  }
  if (rows.length < 40) throw new Error(`Taiwan 50: only ${rows.length} rows matched`);
  return { asOf, currency: 'TWD', source: 'TWSE daily closing report', rows };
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

/**
 * Nasdaq-100: members and their ICB industry from Wikipedia's "List of NASDAQ-100 companies" (CC BY-SA, kept
 * current through the December reconstitution and ad-hoc changes), priced with the same grouped daily bars as the S&P 500.
 */
async function nasdaq100(key) {
  const res = await fetch('https://en.wikipedia.org/w/index.php?title=List_of_NASDAQ-100_companies&action=raw', {
    headers: { 'User-Agent': 'rate-data/1.0 (https://github.com/lkc-studio/rate-data)' },
  });
  if (!res.ok) throw new Error(`Nasdaq-100 list: HTTP ${res.status}`);
  const text = await res.text();
  const table = text.slice(text.indexOf('id="constituents"'));
  const members = [];
  for (const line of table.slice(0, table.indexOf('\n|}')).split('\n')) {
    // | ADBE || [[Adobe Inc.]] || {{ISIN|…}} || Technology || Software
    const m = /^\|\s*([A-Z.]{1,6})\s*\|\|\s*(.+?)\s*\|\|\s*.*?\|\|\s*([^|]+?)\s*\|\|/.exec(line);
    if (!m) continue;
    const name = m[2].replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1').replace(/\s*\((company)\)/i, '').trim();
    members.push({ code: m[1], name, sector: m[3] });
  }
  if (members.length < 95) throw new Error(`Nasdaq-100 list: only ${members.length} members parsed`);
  const [last, prev] = await usDays(key);
  const rows = [];
  for (const m of members) {
    const b = last.bars.get(m.code);
    if (!b) continue;
    rows.push({ code: m.code, name: m.name, sector: m.sector, open: b.o, high: b.h, low: b.l, close: b.c, prev: prev?.bars.get(m.code)?.c ?? null, volume: b.v });
  }
  if (rows.length < 90) throw new Error(`Nasdaq-100: only ${rows.length} rows matched`);
  return { asOf: last.iso, currency: 'USD', source: 'Massive grouped daily bars; list: Wikipedia (CC BY-SA)', rows };
}

/**
 * PHLX Semiconductor (SOX): 30 members, reconstituted once a year after the third Friday of September
 * (kept here by hand — last checked after the 21 Sep 2026 reconstitution), priced from Massive grouped daily bars.
 * Sector is the part of the chip chain each company works in.
 */
const SOX = [
  ['NVDA', 'NVIDIA', 'Chip design'], ['AVGO', 'Broadcom', 'Chip design'], ['AMD', 'AMD', 'Chip design'], ['QCOM', 'Qualcomm', 'Chip design'],
  ['MRVL', 'Marvell', 'Chip design'], ['ARM', 'Arm Holdings', 'Chip design'], ['MPWR', 'Monolithic Power', 'Chip design'], ['ALAB', 'Astera Labs', 'Chip design'],
  ['CRDO', 'Credo Technology', 'Chip design'], ['MTSI', 'MACOM', 'Chip design'], ['LSCC', 'Lattice Semiconductor', 'Chip design'], ['SITM', 'SiTime', 'Chip design'],
  ['TXN', 'Texas Instruments', 'Analog & embedded'], ['ADI', 'Analog Devices', 'Analog & embedded'], ['NXPI', 'NXP Semiconductors', 'Analog & embedded'],
  ['ON', 'onsemi', 'Analog & embedded'], ['MCHP', 'Microchip Technology', 'Analog & embedded'],
  ['MU', 'Micron Technology', 'Memory'],
  ['INTC', 'Intel', 'Foundry & manufacturing'], ['TSM', 'TSMC (ADR)', 'Foundry & manufacturing'], ['GFS', 'GlobalFoundries', 'Foundry & manufacturing'],
  ['TSEM', 'Tower Semiconductor', 'Foundry & manufacturing'], ['COHR', 'Coherent', 'Foundry & manufacturing'],
  ['AMAT', 'Applied Materials', 'Equipment & materials'], ['LRCX', 'Lam Research', 'Equipment & materials'], ['KLAC', 'KLA', 'Equipment & materials'],
  ['ASML', 'ASML (ADR)', 'Equipment & materials'], ['TER', 'Teradyne', 'Equipment & materials'], ['ENTG', 'Entegris', 'Equipment & materials'],
  ['Q', 'Qnity Electronics', 'Equipment & materials'],
];

async function sox(key) {
  const [last, prev] = await usDays(key);
  const rows = [];
  for (const [code, name, sector] of SOX) {
    const b = last.bars.get(code);
    if (!b) continue;
    rows.push({ code, name, sector, open: b.o, high: b.h, low: b.l, close: b.c, prev: prev?.bars.get(code)?.c ?? null, volume: b.v });
  }
  if (rows.length < 25) throw new Error(`SOX: only ${rows.length} rows matched`);
  return { asOf: last.iso, currency: 'USD', source: 'Massive grouped daily bars; list: PHLX Semiconductor (Sep 2026)', rows };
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

/**
 * Taiwan extras for every listed and OTC stock: valuation (PE, dividend yield, PB), the three
 * institutional investors' net buying (shares), margin and short balances (lots of 1,000 shares),
 * and the upcoming ex-dividend / ex-rights calendar. All from TWSE and TPEx open data.
 */
async function taiwanExtra() {
  const by = new Map();
  const row = (code) => {
    if (!by.has(code)) by.set(code, { code, pe: null, dy: null, pb: null, fi: null, it: null, dl: null, tot: null, mb: null, mc: null, sb: null, sc: null });
    return by.get(code);
  };
  const asOf = {};
  const ua = { headers: { 'user-agent': 'Mozilla/5.0 (rate-data updater)', accept: 'application/json' } };
  const part = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      console.warn(`tw_extra ${name}: ${e}`);
    }
  };

  await part('valuation TWSE', async () => {
    const j = await getJson('https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL', ua);
    for (const r of j) if (twKeep(r.Code)) Object.assign(row(r.Code), { pe: num(r.PEratio), dy: num(r.DividendYield), pb: num(r.PBratio) });
    asOf.valuation = rocDate(j[0].Date);
  });
  await part('valuation TPEx', async () => {
    const j = await getJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis', ua);
    for (const r of j) if (twKeep(r.SecuritiesCompanyCode)) Object.assign(row(r.SecuritiesCompanyCode), { pe: num(r.PriceEarningRatio), dy: num(r.YieldRatio), pb: num(r.PriceBookRatio) });
  });

  await part('institutions TWSE', async () => {
    // The daily report is only on the website API, by date: walk back to the latest trading day.
    for (let k = 0; k < 8; k++) {
      const d = new Date(Date.now() + 8 * 3600e3 - k * 86400e3).toISOString().slice(0, 10);
      const j = await getJson(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${d.replace(/-/g, '')}&selectType=ALLBUT0999&response=json`, ua);
      if (j.stat === 'OK' && j.data?.length) {
        const f = (name) => j.fields.indexOf(name);
        const [ci, fi, it, dl, tot] = [f('證券代號'), f('外陸資買賣超股數(不含外資自營商)'), f('投信買賣超股數'), f('自營商買賣超股數'), f('三大法人買賣超股數')];
        if ([ci, fi, it, dl, tot].some((x) => x < 0)) throw new Error('T86 fields changed');
        for (const r of j.data) {
          const code = String(r[ci]).trim();
          if (twKeep(code)) Object.assign(row(code), { fi: num(r[fi]), it: num(r[it]), dl: num(r[dl]), tot: num(r[tot]) });
        }
        asOf.institutions = d;
        return;
      }
      await sleep(1500);
    }
    throw new Error('no T86 data in the last 8 days');
  });
  await part('institutions TPEx', async () => {
    const j = await getJson('https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading', ua);
    for (const r of j) {
      const code = r.SecuritiesCompanyCode;
      if (!twKeep(code)) continue;
      Object.assign(row(code), {
        fi: num(pick(r, 'Foreign Investors include Mainland Area Investors (Foreign Dealers excluded)-Difference', 'ForeignInvestorsInclude MainlandAreaInvestors-Difference')),
        it: num(r['SecuritiesInvestmentTrustCompanies-Difference']),
        dl: num(r['Dealers-Difference']),
        tot: num(r.TotalDifference),
      });
    }
    asOf.institutionsOtc = rocDate(j[0].Date);
  });

  await part('margin TWSE', async () => {
    const j = await getJson('https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN', ua);
    for (const r of j) {
      const code = r['股票代號'];
      if (!twKeep(code)) continue;
      const mb = num(r['融資今日餘額']), mp = num(r['融資前日餘額']), sb = num(r['融券今日餘額']), sp = num(r['融券前日餘額']);
      Object.assign(row(code), { mb: mb ?? 0, mc: (mb ?? 0) - (mp ?? 0), sb: sb ?? 0, sc: (sb ?? 0) - (sp ?? 0) });
    }
  });
  await part('margin TPEx', async () => {
    const j = await getJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_margin_balance', ua);
    for (const r of j) {
      const code = r.SecuritiesCompanyCode;
      if (!twKeep(code)) continue;
      const mb = num(r.MarginPurchaseBalance), mp = num(r.MarginPurchaseBalancePreviousDay), sb = num(r.ShortSaleBalance), sp = num(r.ShortSaleBalancePreviousDay);
      Object.assign(row(code), { mb: mb ?? 0, mc: (mb ?? 0) - (mp ?? 0), sb: sb ?? 0, sc: (sb ?? 0) - (sp ?? 0) });
    }
    asOf.margin = rocDate(j[0].Date);
  });

  const exdiv = [];
  await part('ex-dividend TWSE', async () => {
    const j = await getJson('https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL', ua);
    for (const r of j) exdiv.push([rocDate(r.Date), r.Code, r.Name, r.Exdividend, num(r.CashDividend), num(r.StockDividendRatio), 'TWSE']);
  });
  await part('ex-dividend TPEx', async () => {
    const j = await getJson('https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost', ua);
    for (const r of j) exdiv.push([rocDate(r.ExRrightsExDividendDate), r.SecuritiesCompanyCode, r.CompanyName, String(r.ExRrightsExDividend).replace(/^除/, ''), num(r.CashDividend), num(r.StockDividendRatio), 'TPEx']);
  });
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const soon = exdiv.filter((e) => e[0] >= today).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));

  const cols = ['code', 'pe', 'dy', 'pb', 'fi', 'it', 'dl', 'tot', 'mb', 'mc', 'sb', 'sc'];
  const rows = [...by.values()].map((r) => cols.map((c) => r[c]));
  if (rows.length < 500) throw new Error(`tw_extra: only ${rows.length} rows`);
  return {
    asOf: asOf.institutions ?? asOf.valuation ?? today,
    parts: asOf,
    source: 'TWSE OpenAPI and website (BWIBBU_ALL, T86, MI_MARGN, TWT48U_ALL) + TPEx OpenAPI',
    units: { institutions: 'shares', margin: 'lots of 1,000 shares' },
    columns: cols,
    rows,
    exdivColumns: ['date', 'code', 'name', 'kind', 'cash', 'stockRatio', 'board'],
    exdiv: soon,
  };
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
// TW_ONLY=1: the quick run soon after the Taiwan close refreshes Taiwan files only.
const TW_ONLY = process.env.TW_ONLY === '1';
if (!TW_ONLY) try {
  await writeAll('crypto', await crypto());
} catch (e) {
  console.warn(String(e), '— keeping previous crypto');
}
try {
  await writeAll('tw_extra', await taiwanExtra());
} catch (e) {
  console.warn(String(e), '— keeping previous tw_extra');
}
try {
  await writeAll('tw_all', await taiwanAll());
} catch (e) {
  console.warn(String(e), '— keeping previous tw_all');
}
if (TW_ONLY) console.log('TW_ONLY: skipping US quotes');
else if (process.env.MASSIVE_API_KEY) {
  try {
    out.indexes.sp500 = await sp500(process.env.MASSIVE_API_KEY);
    console.log('S&P 500:', out.indexes.sp500.rows.length, out.indexes.sp500.asOf);
  } catch (e) {
    console.warn(String(e), '— keeping previous S&P 500');
  }
  try {
    out.indexes.ndx = await nasdaq100(process.env.MASSIVE_API_KEY);
    console.log('Nasdaq-100:', out.indexes.ndx.rows.length, out.indexes.ndx.asOf);
  } catch (e) {
    console.warn(String(e), '— keeping previous Nasdaq-100');
  }
  try {
    out.indexes.sox = await sox(process.env.MASSIVE_API_KEY);
    console.log('SOX:', out.indexes.sox.rows.length, out.indexes.sox.asOf);
  } catch (e) {
    console.warn(String(e), '— keeping previous SOX');
  }
  try {
    await writeAll('us_all', await usAll(process.env.MASSIVE_API_KEY));
  } catch (e) {
    console.warn(String(e), '— keeping previous us_all');
  }
} else console.warn('MASSIVE_API_KEY not set — skipping S&P 500 (add it under Settings → Secrets → Actions)');

if (taiex?.value) out.taiex = taiex;
out.updatedAt = new Date().toISOString();
await writeFile(OUT, JSON.stringify(out));
