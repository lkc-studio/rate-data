// Hong Kong stock list for the app's search and watchlist: every HKEX equity and ETF with its
// Chinese and English name (from HKEX's own List of Securities), plus the Hang Seng Index constituents.
// Prices are not stored here: the app asks Yahoo Finance for them. Writes data/hk_all.json.
// Needs the npm package xlsx (installed by the workflow).
import { readFile, writeFile } from 'node:fs/promises';
import XLSX from 'xlsx';

const OUT = new URL('../data/hk_all.json', import.meta.url);
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; rate-data)' };
const LIST = {
  en: 'https://www.hkex.com.hk/eng/services/trading/securities/securitieslists/ListOfSecurities.xlsx',
  zh: 'https://www.hkex.com.hk/chi/services/trading/securities/securitieslists/ListOfSecurities_c.xlsx',
};

async function sheet(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  // HKEX's file declares a too-small sheet range; rebuild it from the cells actually present.
  let maxR = 0, maxC = 0;
  for (const k of Object.keys(ws)) {
    if (k[0] === '!') continue;
    const a = XLSX.utils.decode_cell(k);
    if (a.r > maxR) maxR = a.r;
    if (a.c > maxC) maxC = a.c;
  }
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  const h = rows.findIndex((r) => /stock code|股份代號/i.test(String(r[0])));
  if (h < 0) throw new Error(`${url}: header not found`);
  const date = rows.slice(0, h).flat().join(' ').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return { head: rows[h].map(String), rows: rows.slice(h + 1), asOf: date ? `${date[3]}-${date[2]}-${date[1]}` : null };
}

let old = null;
try {
  old = JSON.parse(await readFile(OUT, 'utf8'));
} catch {}

const en = await sheet(LIST.en);
const zh = await sheet(LIST.zh).catch((e) => (console.warn(String(e)), null));
const col = (head, re) => head.findIndex((c) => re.test(c));
const ce = { code: 0, name: col(en.head, /name of securities/i), cat: col(en.head, /^category/i), sub: col(en.head, /sub-category/i) };
const zhName = new Map();
if (zh) {
  const n = col(zh.head, /股份名稱|證券名稱/);
  for (const r of zh.rows) if (r[0]) zhName.set(String(r[0]).trim().padStart(5, '0'), String(r[n]).trim());
}

const rows = [];
for (const r of en.rows) {
  const code = String(r[ce.code]).trim().padStart(5, '0');
  if (!/^\d{5}$/.test(code)) continue;
  const cat = String(r[ce.cat]).trim();
  const sub = ce.sub >= 0 ? String(r[ce.sub]).trim() : '';
  const etf = /exchange traded products/i.test(cat);
  if (!(/^equity$/i.test(cat) || etf)) continue;
  if (/^equity$/i.test(cat) && /preference|warrant|rights/i.test(sub)) continue;
  // Code as people type it: 700, 5, 2800 (Yahoo wants 0700.HK; the app adds the zeros).
  const short = String(Number(code));
  rows.push([short, zhName.get(code) || String(r[ce.name]).trim(), String(r[ce.name]).trim(), etf ? 'ETF' : 'EQ']);
}
if (rows.length < 1000) {
  console.log('HEAD', JSON.stringify(en.head), JSON.stringify(ce));
  console.log('SAMPLE', JSON.stringify(en.rows.slice(0, 8)));
  console.log('CATS', JSON.stringify([...new Set(en.rows.map((r) => r[ce.cat]))].slice(0, 30)));
}
if (rows.length < 1000) throw new Error(`only ${rows.length} rows, keeping the old file`);

// Hang Seng Index constituents, read from the Wikipedia article's constituent table (SEHK codes).
let hsi = old?.hsi ?? [];
try {
  const res = await fetch('https://en.wikipedia.org/w/index.php?title=Hang_Seng_Index&action=raw', { headers: UA });
  if (!res.ok) throw new Error(`Wikipedia HTTP ${res.status}`);
  const text = await res.text();
  const codes = [...new Set([...text.matchAll(/\{\{\s*SEHK\s*\|\s*0*(\d{1,5})\s*\}\}/gi)].map((m) => String(Number(m[1]))))];
  const known = new Set(rows.map((r) => r[0]));
  const ok = codes.filter((c) => known.has(c));
  if (ok.length >= 60 && ok.length <= 120) hsi = ok;
  else console.warn(`HSI: ${ok.length} codes found, keeping ${hsi.length}`);
} catch (e) {
  console.warn(String(e));
}

const out = { asOf: en.asOf, source: 'HKEX List of Securities; HSI constituents from Wikipedia', columns: ['code', 'name', 'nameEn', 'type'], rows, hsi };
await writeFile(OUT, JSON.stringify(out));
console.log('HK', rows.length, 'rows, HSI', hsi.length, 'as of', en.asOf, rows.find((r) => r[0] === '700'));
