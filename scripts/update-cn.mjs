// Mainland China A-share list for the app's search and watchlist: every Shanghai and Shenzhen A-share with its
// Chinese name (Traditional and Simplified). Prices are not stored here: the app asks Yahoo Finance for them
// (600519.SS, 300308.SZ). Writes data/cn_all.json.
// Source: Eastmoney's public stock list; if that fails, the exchanges' own lists (SSE JSON, SZSE xlsx).
// Needs the npm packages opencc-js and xlsx (installed by the workflow).
import { writeFile } from 'node:fs/promises';
import * as OpenCC from 'opencc-js';
import XLSX from 'xlsx';

const OUT = new URL('../data/cn_all.json', import.meta.url);
const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' };
const toHant = OpenCC.Converter({ from: 'cn', to: 'hk' });

async function json(url, headers = {}) {
  const res = await fetch(url, { headers: { ...UA, ...headers } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const text = await res.text();
  // SSE answers JSONP when asked; strip any wrapper.
  return JSON.parse(text.replace(/^[^({]*\(/, '').replace(/\);?\s*$/, ''));
}

/** Eastmoney: Shanghai main + STAR (m:1), Shenzhen main + ChiNext (m:0). f12 code, f13 exchange, f14 name. */
async function eastmoney() {
  const fs = 'm:1+t:2,m:1+t:23,m:0+t:6,m:0+t:80';
  const out = new Map();
  for (let pn = 1; pn <= 200; pn++) {
    const j = await json(`https://push2.eastmoney.com/api/qt/clist/get?pn=${pn}&pz=100&po=0&np=1&fltt=2&invt=2&fid=f12&fs=${fs}&fields=f12,f13,f14`);
    const diff = j?.data?.diff ?? [];
    const list = Array.isArray(diff) ? diff : Object.values(diff);
    for (const r of list) out.set(String(r.f12), { code: String(r.f12), name: String(r.f14), ex: r.f13 === 1 ? 'SS' : 'SZ' });
    const total = Number(j?.data?.total ?? 0);
    if (!list.length || out.size >= total) break;
  }
  return [...out.values()];
}

/** Shanghai Stock Exchange: main board (1) and STAR (8). */
async function sse() {
  const out = [];
  for (const type of ['1', '8']) {
    const j = await json(
      `https://query.sse.com.cn/sseQuery/commonQuery.do?STOCK_TYPE=${type}&REG_PROVINCE=&CSRC_CODE=&STOCK_CODE=&sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L&COMPANY_STATUS=2,4,5,7,8&type=inParams&isPagination=true&pageHelp.cacheSize=1&pageHelp.beginPage=1&pageHelp.pageSize=10000&pageHelp.pageNo=1&pageHelp.endPage=1`,
      { Referer: 'https://www.sse.com.cn/' },
    );
    for (const r of j?.result ?? j?.pageHelp?.data ?? []) {
      const code = String(r.A_STOCK_CODE ?? r.SECURITY_CODE_A ?? '').trim();
      const name = String(r.SEC_NAME_CN ?? r.SECURITY_ABBR_A ?? r.COMPANY_ABBR ?? '').trim();
      if (/^\d{6}$/.test(code) && name) out.push({ code, name, ex: 'SS' });
    }
  }
  return out;
}

/** Shenzhen Stock Exchange A-share list (xlsx). */
async function szse() {
  const res = await fetch('https://www.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1110&TABKEY=tab1&random=0.5', { headers: { ...UA, Referer: 'https://www.szse.cn/' } });
  if (!res.ok) throw new Error(`SZSE HTTP ${res.status}`);
  const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
  const head = rows[0].map(String);
  const c = head.findIndex((h) => /A股代码/.test(h));
  const n = head.findIndex((h) => /A股简称/.test(h));
  if (c < 0 || n < 0) throw new Error(`SZSE header: ${JSON.stringify(head)}`);
  return rows
    .slice(1)
    .map((r) => ({ code: String(r[c]).trim().padStart(6, '0'), name: String(r[n]).trim(), ex: 'SZ' }))
    .filter((r) => /^\d{6}$/.test(r.code) && r.name);
}

let list = [];
let source = 'Eastmoney stock list';
try {
  list = await eastmoney();
  console.log('Eastmoney', list.length);
} catch (e) {
  console.warn(String(e));
}
if (list.length < 4000) {
  source = 'SSE and SZSE stock lists';
  const parts = await Promise.allSettled([sse(), szse()]);
  for (const p of parts) p.status === 'fulfilled' ? console.log('exchange list', p.value.length) : console.warn(String(p.reason));
  const fromExchanges = parts.flatMap((p) => (p.status === 'fulfilled' ? p.value : []));
  if (fromExchanges.length > list.length) list = fromExchanges;
}
// Exchange from the code when a source does not say: 6xxxxx (incl. STAR 688) Shanghai, 0/3xxxxx Shenzhen.
list = list.filter((r) => /^(60|68|00|30)\d{4}$/.test(r.code)).map((r) => ({ ...r, ex: r.code.startsWith('6') ? 'SS' : 'SZ' }));
if (list.length < 4000) throw new Error(`only ${list.length} rows, keeping the old file`);

// Names: Eastmoney uses full-width letters and spaces in some (e.g. ＊ST); tidy, then convert to Traditional.
const tidy = (s) => s.replace(/\s+/g, '').replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
const rows = list
  .sort((a, b) => a.code.localeCompare(b.code))
  .map((r) => {
    const hans = tidy(r.name);
    return [r.code, toHant(hans), hans, r.ex];
  });

const asOf = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
await writeFile(OUT, JSON.stringify({ asOf, source, columns: ['code', 'name', 'nameHans', 'ex'], rows }));
console.log('CN', rows.length, 'rows as of', asOf, rows.find((r) => r[0] === '600519'), rows.find((r) => r[0] === '300308'));
