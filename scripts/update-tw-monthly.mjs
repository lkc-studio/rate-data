#!/usr/bin/env node
/**
 * Two official monthly series for the free Taiwan housing app (hktw-free). Node 20+ and unzip:
 *   node scripts/update-tw-monthly.mjs OUTDIR [PREVDIR]
 *
 *  - 五大銀行新承做購屋貸款利率: the Central Bank's own table (cbc.gov.tw 五大銀行新承做放款金額與利率, .ods). Every month since 1994-07.
 *  - Births and deaths by household registration, with the ministry's own crude rates: 內政部統計處 出生人數性別概況─按區域別分
 *    (data.gov.tw 14233) and the matching table of deaths. Every month since 1994-01, by city.
 * Both under 政府資料開放授權條款第 1 版. OUTDIR gets monthly.json:
 *   { asOf, loan: [[YYYY-MM, rate %]], births, deaths: { all|city code: [[YYYY-MM, people, crude rate]] } }, oldest first.
 * A series that cannot be read keeps its previous figures, and the run then fails after publishing so that it shows.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [OUT, PREV] = process.argv.slice(2);
if (!OUT) throw new Error('usage: update-tw-monthly.mjs OUTDIR [PREVDIR]');
const LOAN = 'https://www.cbc.gov.tw/tw/cp-528-1079-b4682-1.html';
const FIRST = '8301';
const CITIES = {
  a: '臺北市', f: '新北市', h: '桃園市', b: '臺中市', d: '臺南市', e: '高雄市',
  c: '基隆市', o: '新竹市', j: '新竹縣', k: '苗栗縣', n: '彰化縣', m: '南投縣', p: '雲林縣',
  i: '嘉義市', q: '嘉義縣', t: '屏東縣', g: '宜蘭縣', u: '花蓮縣', v: '臺東縣', x: '澎湖縣', w: '金門縣', z: '連江縣',
};
const codeOf = Object.fromEntries(Object.entries(CITIES).map(([k, v]) => [v, k]));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (rate-data updater)' }, signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i === 3) throw new Error(`${url}: ${e.message}`);
      await sleep(3000 * (i + 1));
    }
  }
}
const now = new Date(Date.now() + 8 * 3600e3);
const today = now.toISOString().slice(0, 10);
const nextMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };

/** The sheet's rows as text, repeated cells written out. */
export function odsRows(xml) {
  return [...xml.matchAll(/<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/g)].map(([, row]) =>
    [...row.matchAll(/<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)].flatMap(([, attr, body]) => {
      const text = [...(body ?? '').matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)].map((p) => p[1].replace(/<[^>]*>/g, '')).join(' ').trim();
      return Array(Math.min(Number(/number-columns-repeated="(\d+)"/.exec(attr)?.[1] ?? 1), 30)).fill(text);
    }));
}
/** [[YYYY-MM, 購屋貸款 rate]]: the month, then 購屋貸款 amount and rate come first in every row. */
export function loanRates(rows) {
  const out = new Map();
  for (const r of rows) {
    const c = r.filter(Boolean);
    const m = /^(\d{2,3})\s*\/\s*(\d{1,2})$/.exec(c[0] ?? '');
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) continue;
    const amount = Number((c[1] ?? '').replace(/,/g, '')), rate = Number(c[2]);
    if (!(amount > 1000) || !(rate > 0 && rate < 15)) throw new Error(`unexpected loan row ${c.slice(0, 4).join(' | ')}`);
    out.set(`${Number(m[1]) + 1911}-${m[2].padStart(2, '0')}`, rate);
  }
  return [...out].sort((a, b) => a[0].localeCompare(b[0]));
}
async function loan() {
  const html = (await get(LOAN)).toString('utf8');
  const link = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g)].filter(([a]) => /\bods\b/i.test(a)).map((m) => m[1]).find((h) => /dl-/.test(h));
  if (!link) throw new Error(`no .ods link: ${[...html.matchAll(/<a\b[^>]*dl-[^>]*>/g)].map((m) => m[0]).join(' ').slice(0, 600)}`);
  const dir = mkdtempSync(join(tmpdir(), 'ods-'));
  writeFileSync(join(dir, 'f.ods'), await get(new URL(link, LOAN).href));
  const xml = execFileSync('unzip', ['-p', join(dir, 'f.ods'), 'content.xml'], { maxBuffer: 256e6 }).toString('utf8');
  const list = loanRates(odsRows(xml));
  for (let i = 1; i < list.length; i++) if (list[i][0] !== nextMonth(list[i - 1][0])) throw new Error(`loan months jump from ${list[i - 1][0]} to ${list[i][0]}`);
  if (list.length < 300) throw new Error(`only ${list.length} loan months`);
  return list;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

/**
 * One table of the ministry's statistics database: { code: [[YYYY-MM, people, rate a year per thousand]] }. word is 出生 or 死亡, and both the
 * table's own headings must carry it, so a wrong table is refused.
 */
async function register(funid, word) {
  const y = now.getUTCFullYear() - 1911;
  const rows = parseCsv((await get(`https://statis.moi.gov.tw/micst/webMain.aspx?sys=220&kind=21&type=1&funid=${funid}&cycle=41&outmode=12&utf=1&compmode=0&outkind=3&fldspc=0,7,&codspc0=0,2,3,2,6,1,9,1,12,1,15,16,&ym=${FIRST}&ymt=${y}12`)).toString('utf8').replace(/^\ufeff/, ''));
  console.log(funid, rows.length, JSON.stringify(rows.slice(0, 5)), JSON.stringify(rows.slice(-3)));
  const head = rows.find((r) => r.some((c) => new RegExp(`粗${word}率`).test(c)));
  const people = head?.findIndex((c) => new RegExp(`${word}(登記)?人?數`).test(c)) ?? -1, rate = head?.findIndex((c) => new RegExp(`粗${word}率`).test(c)) ?? -1;
  if (people < 1 || rate < 1) throw new Error(`${funid}: headings not found`);
  const by = {};
  for (const r of rows) {
    const m = /^(\d{2,3})年\s*(\d{1,2})月\s*\/\s*([^/]+)$/.exec((r[0] ?? '').trim());
    const code = m && (m[3].trim() === '區域別總計' ? 'all' : codeOf[m[3].trim()]);
    if (!code) continue;
    const n = Number(r[people].replace(/,/g, '')), p = Number(r[rate]);
    if (!Number.isInteger(n) || !(p >= 0)) continue; // months not published yet
    (by[code] ??= []).push([`${Number(m[1]) + 1911}-${m[2].padStart(2, '0')}`, n, p]);
  }
  for (const l of Object.values(by)) l.sort((a, b) => a[0].localeCompare(b[0]));
  if (Object.keys(by).length !== 23 || !(by.all?.length >= 300)) throw new Error(`${funid}: ${Object.keys(by).length} places, ${by.all?.length} months`);
  for (const [i, [ym, n]] of by.all.entries()) {
    if (i && ym !== nextMonth(by.all[i - 1][0])) throw new Error(`${funid}: months jump to ${ym}`);
    if (ym >= '2015-01' && n !== Object.entries(by).reduce((a, [k, l]) => a + (k === 'all' ? 0 : l.find((x) => x[0] === ym)?.[1] ?? 0), 0)) throw new Error(`${funid}: cities do not add up in ${ym}`);
  }
  return by;
}

const file = PREV && join(PREV, 'monthly.json');
const prev = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
const failed = [];
const keep = async (name, make) => { try { return await make(); } catch (e) { failed.push(`${name}: ${e.message}`); return prev?.[name] ?? null; } };
const out = { asOf: today, loan: await keep('loan', loan), births: await keep('births', () => register('c0120101', '出生')), deaths: await keep('deaths', () => register('c0130101', '死亡')) };
if (failed.length) { console.error(failed.join('\n')); if (prev) out.asOf = prev.asOf; }
if (!out.loan || !out.births || !out.deaths) throw new Error('nothing to publish');
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'monthly.json'), JSON.stringify(out));
if (failed.length) writeFileSync(join(OUT, '.failed'), '');
console.log('loan', out.loan.length, out.loan[0], out.loan.at(-1), '| births', out.births.all.length, out.births.all.at(-1), '| deaths', out.deaths.all.length, out.deaths.all.at(-1));
