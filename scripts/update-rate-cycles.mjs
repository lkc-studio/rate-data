// Rate cycles vs property prices → data/rate_cycles.json (yearly, for the app's 加息周期 vs 樓價 page).
//  • US federal funds rate (FRED FEDFUNDS, monthly from 1976): December of each year; the current year uses
//    its latest month. Hong Kong rates follow it under the dollar peg.
//  • Centa-City Leading Index (中原城市領先指數 CCL, weekly from 1994): the last reading of each year.
//  • Rating and Valuation Department private domestic price index, all classes (quarterly from Q4 1979,
//    1.4Q.csv): the last quarter of each year.
// Each source is optional: if one fails, the previous file's series is kept.
// Needs FRED_API_KEY.
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../data/rate_cycles.json', import.meta.url);
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; rate-data)', accept: 'application/json, text/plain, */*' };
const KEY = process.env.FRED_API_KEY;

let old = {};
try {
  old = JSON.parse(await readFile(OUT, 'utf8'));
} catch {}

async function get(url, headers = {}) {
  const res = await fetch(url, { headers: { ...UA, ...headers } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

/** [[year, value, latest period label]] keeping the last observation of each year. */
function lastPerYear(obs) {
  const by = new Map();
  for (const [period, v] of obs) if (Number.isFinite(v)) by.set(Number(period.slice(0, 4)), [Number(period.slice(0, 4)), v, period]);
  return [...by.values()].sort((a, b) => a[0] - b[0]);
}

async function fedFunds() {
  if (!KEY) throw new Error('FRED_API_KEY missing');
  const q = new URLSearchParams({ series_id: 'FEDFUNDS', api_key: KEY, file_type: 'json', observation_start: '1976-01-01' });
  const json = await (await get(`https://api.stlouisfed.org/fred/series/observations?${q}`)).json();
  const obs = json.observations.filter((o) => o.value !== '.').map((o) => [o.date.slice(0, 7), Number(o.value)]);
  if (obs.length < 500) throw new Error(`FEDFUNDS: only ${obs.length}`);
  return { source: 'FRED FEDFUNDS（聯邦基金實際利率，月平均）', unit: '%', rows: lastPerYear(obs) };
}

async function ccl() {
  const json = await (await get('https://hk.centanet.com/centanetAPI/api/Index/CCL', { origin: 'https://hk.centanet.com', referer: 'https://hk.centanet.com/CCI/index' })).json();
  const d = json?.ccl?.chartData;
  if (!d?.date?.length || d.date.length !== d.index?.length) throw new Error('CCL: unexpected shape');
  const obs = d.date.map((t, i) => [t.slice(0, 10), Number(d.index[i])]);
  if (obs.length < 1500) throw new Error(`CCL: only ${obs.length}`);
  return { source: '中原地產 中原城市領先指數 CCL（1997 年 7 月 = 100）', rows: lastPerYear(obs), latest: obs[obs.length - 1] };
}

async function rvd() {
  const text = await (await get('https://www.rvd.gov.hk/datagovhk/1.4Q.csv')).text();
  const cells = (l) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((x) => x.replace(/,$/, '').trim().replace(/^"|"$/g, ''));
  const lines = text.split(/\r?\n/).map(cells);
  const head = lines.find((c) => /^quarter$/i.test(c[0] ?? ''));
  const col = head?.findIndex((h) => /^all classes$/i.test(h));
  if (!head || col < 0) throw new Error('1.4Q.csv: no All Classes column');
  const obs = [];
  for (const c of lines) {
    const m = /^(\d{2})-(\d{2})\/(\d{4})$/.exec(c[0] ?? '');
    if (!m) continue;
    const v = Number(c[col]);
    if (Number.isFinite(v)) obs.push([`${m[3]}-Q${Math.ceil(Number(m[2]) / 3)}`, v]);
  }
  if (obs.length < 150) throw new Error(`1.4Q.csv: only ${obs.length}`);
  return { source: '差餉物業估價署 私人住宅售價指數（所有類別，1999 = 100）', rows: lastPerYear(obs) };
}

const out = { asOf: new Date().toISOString().slice(0, 10), note: '每年取年底（或最新）數字' };
for (const [key, fn] of [['usRate', fedFunds], ['ccl', ccl], ['rvd', rvd]]) {
  try {
    out[key] = await fn();
    console.log(key, out[key].rows.length, 'years', JSON.stringify(out[key].rows.slice(-2)));
  } catch (e) {
    console.error(key, 'failed:', e.message);
    if (old[key]) out[key] = old[key];
  }
}
if (!out.usRate && !out.ccl && !out.rvd) process.exit(1);
await writeFile(OUT, JSON.stringify(out) + '\n');
