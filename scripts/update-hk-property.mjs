// Hong Kong property data from official free sources → data/hk_property.json.
//  • Rating and Valuation Department 7.3.csv: domestic sale-and-purchase agreements each month,
//    first-hand (Primary) vs second-hand (Secondary), number and total consideration (HK$ million).
//  • Rating and Valuation Department 1.4M.csv / 1.3M.csv: territory-wide private domestic price and
//    rental indices (1999 = 100), all classes, monthly; P marks provisional figures.
//  • Housing Authority open data: every flat sold in each Home Ownership Scheme (居屋) and Green Form
//    Subsidised Home Ownership Scheme (綠置居) sale exercise, with date, estate, floor, area and price.
//  • Address Lookup Service (Digital Policy Office, als.gov.hk): each estate's position for the app's map, kept in
//    data/hk_estate_geo.json so every estate is looked up once.
// Each source is optional: if one fails, the previous file's part is kept.
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../data/hk_property.json', import.meta.url);
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; rate-data)' };
const SQFT = 10.7639;

let old = null;
try {
  old = JSON.parse(await readFile(OUT, 'utf8'));
} catch {}

async function get(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return null;
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

// ---- First-hand vs second-hand sales (RVD) ----
async function sales() {
  const text = await (await get('https://www.rvd.gov.hk/datagovhk/7.3.csv')).text();
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const c = line.split(',').map((s) => s.trim());
    const m = /^(\d{2})-(\d{4})$/.exec(c[0] ?? '');
    if (!m) continue;
    const v = c.slice(1, 5).map(num);
    if (v.some((x) => !Number.isFinite(x))) continue;
    rows.push([`${m[2]}-${m[1]}`, ...v]);
  }
  if (rows.length < 100) throw new Error(`7.3.csv: only ${rows.length} rows`);
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { columns: ['month', 'primaryN', 'primaryV', 'secondaryN', 'secondaryV'], unitV: 'HK$ million', rows: rows.slice(-60) };
}


// ---- Price and rental indices, all classes (RVD) ----
async function indexSeries(file) {
  const text = await (await get(`https://www.rvd.gov.hk/datagovhk/${file}`)).text();
  // Split on commas outside quotes: headers such as "Classes A, B & C" hold commas.
  const cells = (l) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((x) => x.replace(/,$/, '').trim().replace(/^"|"$/g, '').replace(/""/g, '"'));
  const lines = text.split(/\r?\n/).map(cells);
  const head = lines.find((c) => /^month$/i.test(c[0] ?? ''));
  if (!head) throw new Error(`${file}: header not found`);
  const col = head.findIndex((h) => /^all classes$/i.test(h));
  if (col < 0) throw new Error(`${file}: "All Classes" column not found`);
  const map = new Map();
  for (const c of lines) {
    const m = /^(\d{2})-(\d{4})$/.exec(c[0] ?? '');
    if (!m) continue;
    const v = num(c[col]);
    if (Number.isFinite(v)) map.set(`${m[2]}-${m[1]}`, { v, p: /P/i.test(c[col + 1] ?? '') });
  }
  if (map.size < 100) throw new Error(`${file}: only ${map.size} rows`);
  return map;
}
async function indices() {
  const price = await indexSeries('1.4M.csv');
  let rent = new Map();
  try {
    rent = await indexSeries('1.3M.csv');
  } catch (e) {
    console.warn(String(e));
  }
  const months = [...price.keys()].sort().slice(-120);
  const rows = months.map((m) => [m, price.get(m).v, rent.get(m)?.v ?? null, price.get(m).p || !!rent.get(m)?.p ? 1 : 0]);
  return { columns: ['month', 'price', 'rent', 'provisional'], base: '1999 = 100', rows };
}

// ---- 居屋 / 綠置居 transactions (Housing Authority) ----
const SCHEMES = [];
for (let y = 2018; y <= new Date().getFullYear() + 1; y++) {
  const yy = String(y % 100).padStart(2, '0');
  SCHEMES.push({ id: `HOS${y}`, kind: '居屋', year: y, files: [`ssfs-sale-transactions-0${yy}`] });
  SCHEMES.push({ id: `GSH${y}`, kind: '綠置居', year: y, files: [`ssfs-sale-transactions-g${yy}`, `ssfs-sale-transactions-G${yy}`] });
}

/** Records as objects, whether the file is an array of objects, {data:[...]}, or a header row plus arrays. */
function records(j) {
  let a = Array.isArray(j) ? j : j?.data ?? j?.records ?? j?.result ?? Object.values(j ?? {}).find(Array.isArray) ?? [];
  if (a.length && Array.isArray(a[0])) {
    const head = a[0].map(String);
    a = a.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
  }
  return a.filter((r) => r && typeof r === 'object');
}

/** Find each field by its name (Chinese or English), checked against the values. */
function fieldsOf(rows) {
  const keys = Object.keys(rows[0] ?? {});
  const pick = (re, test = () => true) => keys.find((k) => re.test(k) && rows.slice(0, 20).some((r) => test(r[k])));
  const isDate = (v) => /^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$|^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(String(v ?? '').trim());
  return {
    date: pick(/日期|date/i, isDate) ?? keys.find((k) => rows.slice(0, 20).some((r) => isDate(r[k]))),
    estate: pick(/屋苑|苑名|發展項目|項目名稱|estate|court|development|name of/i, (v) => String(v ?? '').trim().length > 1),
    block: pick(/座|block/i),
    floor: pick(/樓層|floor/i),
    flat: pick(/單位|flat|unit/i, (v) => String(v ?? '').trim().length <= 6),
    areaFt: pick(/平方呎|呎|sq\.?\s*f|ft/i, (v) => num(v) > 50),
    areaM2: pick(/平方米|米|sq\.?\s*m|m2|㎡/i, (v) => num(v) > 5),
    price: pick(/價|price|consideration/i, (v) => num(v) > 100_000),
    address: pick(/地址|address/i),
  };
}
const isoDate = (v) => {
  const s = String(v ?? '').trim();
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
};

async function scheme(s) {
  for (const f of s.files) {
    let j;
    try {
      j = await (await get(`https://data.housingauthority.gov.hk/dataset/ssfs/${f}_tc.json`)).json();
    } catch {
      continue;
    }
    const rows = records(j);
    if (!rows.length) continue;
    const F = fieldsOf(rows);
    console.log(s.id, rows.length, 'rows; fields', JSON.stringify(F), 'sample', JSON.stringify(rows[0]).slice(0, 400));
    if (!F.price || !F.estate) throw new Error(`${s.id}: price/estate field not found in ${JSON.stringify(Object.keys(rows[0]))}`);
    const list = rows
      .map((r) => {
        const price = num(r[F.price]);
        const ft = F.areaFt ? num(r[F.areaFt]) : F.areaM2 ? num(r[F.areaM2]) * SQFT : NaN;
        return {
          date: F.date ? isoDate(r[F.date]) : null,
          estate: String(r[F.estate] ?? '').trim(),
          block: F.block ? String(r[F.block] ?? '').trim() : '',
          floor: F.floor ? String(r[F.floor] ?? '').trim() : '',
          flat: F.flat ? String(r[F.flat] ?? '').trim() : '',
          ft: Number.isFinite(ft) && ft > 50 ? Math.round(ft) : null,
          price,
        };
      })
      .filter((x) => x.estate && Number.isFinite(x.price) && x.price > 100_000);
    if (!list.length) return null;
    const byEstate = new Map();
    for (const x of list) (byEstate.get(x.estate) ?? byEstate.set(x.estate, []).get(x.estate)).push(x);
    const perFt = (l) => {
      const m = median(l.filter((x) => x.ft).map((x) => x.price / x.ft));
      return m == null ? null : Math.round(m);
    };
    const estates = [...byEstate]
      .map(([name, l]) => ({ name, n: l.length, median: Math.round(median(l.map((x) => x.price))), low: Math.min(...l.map((x) => x.price)), high: Math.max(...l.map((x) => x.price)), perFt: perFt(l) }))
      .sort((a, b) => b.n - a.n);
    const recent = [...list]
      .sort((a, b) => ((a.date ?? '') < (b.date ?? '') ? 1 : -1))
      .slice(0, 300)
      .map((x) => [x.date, x.estate, x.block, x.floor, x.flat, x.ft, x.price]);
    const dates = list.map((x) => x.date).filter(Boolean).sort();
    return { id: s.id, kind: s.kind, year: s.year, n: list.length, median: Math.round(median(list.map((x) => x.price))), perFt: perFt(list), from: dates[0] ?? null, to: dates.at(-1) ?? null, estates, recent };
  }
  return null;
}

const out = { asOf: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), source: '差餉物業估價署 7.3 住宅買賣、1.3M/1.4M 租金及售價指數；房屋委員會 居屋及綠置居成交（開放數據）' };
try {
  out.sales = await sales();
  console.log('sales', out.sales.rows.at(-1));
} catch (e) {
  console.warn(String(e));
  out.sales = old?.sales ?? null;
}
try {
  out.index = await indices();
  console.log('index', out.index.rows.at(-1));
} catch (e) {
  console.warn(String(e));
  out.index = old?.index ?? null;
}
const schemes = [];
for (const s of SCHEMES) {
  try {
    const r = await scheme(s);
    if (r) schemes.push(r);
  } catch (e) {
    console.warn(String(e));
  }
}
console.log('schemes', schemes.map((s) => `${s.id}:${s.n}`).join(' '));
// ---- Estate positions (Address Lookup Service), for the map ----
const GEO = new URL('../data/hk_estate_geo.json', import.meta.url);
const inHK = (lat, lng) => lat > 22.13 && lat < 22.57 && lng > 113.82 && lng < 114.45;
/** First pair of Latitude / Longitude values anywhere inside an ALS suggestion. */
function latLng(o) {
  if (!o || typeof o !== 'object') return null;
  if ('Latitude' in o && 'Longitude' in o) {
    const lat = Number(o.Latitude);
    const lng = Number(o.Longitude);
    return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
  }
  for (const v of Object.values(o)) {
    const r = latLng(v);
    if (r) return r;
  }
  return null;
}
async function geocode(names) {
  let cache = {};
  try {
    cache = JSON.parse(await readFile(GEO, 'utf8'));
  } catch {}
  const found = {};
  const missed = [];
  let asked = 0;
  let answered = 0;
  for (const name of names) {
    if (name in cache || asked >= 120) continue;
    asked++;
    try {
      const res = await fetch(`https://www.als.gov.hk/lookup?q=${encodeURIComponent(name)}&n=5`, { headers: { ...UA, accept: 'application/json' } });
      if (!res.ok) throw new Error(`ALS HTTP ${res.status}`);
      const j = await res.json();
      answered++;
      // Only a suggestion that names the estate counts; the rest are near matches elsewhere.
      const hit = (j?.SuggestedAddress ?? []).map((s) => (JSON.stringify(s).includes(name) ? latLng(s) : null)).find((g) => g && inHK(g[0], g[1]));
      if (hit) found[name] = [Number(hit[0].toFixed(5)), Number(hit[1].toFixed(5))];
      else missed.push(name);
    } catch (e) {
      console.warn('geo', name, String(e));
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  Object.assign(cache, found);
  // Remember misses only when some lookups worked, so a change in the service's answer can't mark every estate as unknown.
  if (Object.keys(found).length) for (const name of missed) cache[name] = null;
  console.log('geo', `asked ${asked}, answered ${answered}, found ${Object.keys(found).length}, missed ${missed.length}`, missed.slice(0, 10).join(' '));
  await writeFile(GEO, JSON.stringify(cache, null, 1) + '\n');
  return Object.fromEntries(names.filter((n) => cache[n]).map((n) => [n, cache[n]]));
}

out.subsidised = schemes.length ? { recentColumns: ['date', 'estate', 'block', 'floor', 'flat', 'sqft', 'price'], schemes: schemes.sort((a, b) => b.year - a.year || a.kind.localeCompare(b.kind)) } : old?.subsidised ?? null;
if (!out.sales && !out.subsidised && !out.index) throw new Error('no Hong Kong property data');
try {
  const names = [...new Set((out.subsidised?.schemes ?? []).flatMap((s) => s.estates.map((e) => e.name)))];
  out.geo = await geocode(names);
} catch (e) {
  console.warn(String(e));
  if (old?.geo) out.geo = old.geo;
}
await writeFile(OUT, JSON.stringify(out));
console.log('hk_property written');
