#!/usr/bin/env node
/**
 * Official housing news for the free Taiwan housing app (hktw-free). Node 20+:  node scripts/update-tw-news.mjs OUTDIR
 *
 * Two sources, both under 政府資料開放授權條款第 1 版: the Ministry of the Interior's 新聞發布 (data.gov.tw 8650), kept when the title
 * names a housing subject, and the Central Bank's own list of real-estate credit press releases. Titles and text are the
 * agencies' own words, unchanged; attachments and the press contact's name and telephone are left out. One of the ministry's own
 * pictures is kept per release, made small (its site's 政府網站資料開放宣告 lets anyone adapt them with credit). Needs `sharp`.
 * Also the bank's own table of policy rates (央行貼放利率).
 * OUTDIR gets index.json: { asOf, rates, items: [{ id, date, org, unit, title, img? }] }, newest first, and
 * text/<id>.json: the paragraphs of each release, and img/<id>.jpg where `img` (the picture's caption, maybe '') is present.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const OUT = process.argv[2];
if (!OUT) throw new Error('usage: update-tw-news.mjs OUTDIR');
const YEARS = 2;
const MOI = 'https://www.moi.gov.tw/';
const CBC = 'https://www.cbc.gov.tw/tw/lp-4220-1';
const HOUSING = /房|住宅|社宅|租屋|租金|租賃|包租|不動產|實價|預售|建案|建商|都更|都市更新|危老|老宅|公寓|大廈|地價|地籍|地政|新市鎮|容積|仲介|經紀業|購屋|屋主|成屋|電梯|建物|建築物|區段徵收|市地重劃/;
/** Same words, other subjects (police, fire safety, temples), and party disputes over budgets. */
const OTHER = /消防|警政|警察|詐騙集團|暖房|溫室|房間|毒|民防|防空|宗教|宮廟|民眾黨|立委|預算.*(?:刪|凍)|(?:刪|凍).*預算/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function page(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(40000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.text();
    } catch (e) {
      if (i === 3) throw new Error(`${url}: ${e.message}`);
      await sleep(3000 * (i + 1));
    }
  }
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–', middot: '·', bull: '•', times: '×', deg: '°', permil: '‰', ensp: ' ', emsp: ' ' };
const decode = (s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, k) => (k[0] === '#' ? String.fromCodePoint(k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1))) : ENT[k] ?? m));
const plain = (html) => decode(html.replace(/<[^>]*>/g, '')).replace(/[\s\u200b\ufeff]+/g, ' ').trim();
const paragraphs = (html) =>
  html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/[\r\n]+/g, ' ')
    .split(/<br\s*\/?>|<\/(?:p|div|li|tr|h\d)>/i).map((x) => plain(x.replace(/<\/t[dh]>/gi, '　'))).filter(Boolean);
/** ROC "115-12-24" or "115.3.19" → "2026-12-24". */
const roc = (s) => { const m = /(\d{2,3})[-.](\d{1,2})[-.](\d{1,2})/.exec(s); return m ? `${Number(m[1]) + 1911}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''; };
const between = (s, a, b) => { const i = s.indexOf(a); if (i < 0) return ''; const j = s.indexOf(b, i); return s.slice(i + a.length, j < 0 ? undefined : j); };

const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const since = `${Number(today.slice(0, 4)) - YEARS}${today.slice(4)}`;

/** The release's pictures as [address, caption], and the one that says most: places and buildings first, people at a microphone last. */
const pictures = (html) => [...html.matchAll(/<a\b[^>]*href="([^"]*\/relpic\/[^"]+\.(?:jpe?g|png))"[^>]*>([\s\S]{0,400}?)<\/a>/gi)].map((m) => [
  decode(m[1]), plain(/title="([^"]*)"/i.exec(m[0])?.[1] ?? /alt="([^"]*)"/i.exec(m[2])?.[1] ?? '').replace(/[\[(（]?(?:另開(?:新)?視窗|開啟新視窗)[\])）]?/g, '').replace(/^\[\s*\]/, '').replace(/\.(?:jpe?g|png)$/i, '').replace(/_\d+$/, '')
    .replace(/^圖\s*\d+\s*[-－.、]?\s*/, '').replace(/^\d{1,2}(?=[^\d年月日/])[\s\-_.、]*/, '').replace(/_/g, '　').trim()]);
const worth = (c) => (/外觀|空拍|鳥瞰|模擬|透視|完工|安居|好室|社宅|社會住宅|大樓|現況|重建後|施工|動土|開工/.test(c) ? 3 : 0) + (/合影|合照/.test(c) ? 1 : 0) - (/致詞|致辭|發言|說明$|受訪|次長|部長|署長|司長|所長|組長|主任|總統|委員/.test(c) ? 3 : 0) - (readable(c) ? 0 : 1);
const readable = (c) => (/^[\w\s().-]*$/.test(c) || /^\d{6,}/.test(c) ? '' : c);
/** Share of a picture held by its three commonest colours: low for photographs, high for charts, tables and slides. */
async function flatness(buf) {
  const px = await sharp(buf).resize(80, 80, { fit: 'fill' }).flatten({ background: '#fff' }).toColourspace('srgb').raw().toBuffer();
  const n = new Map();
  for (let i = 0; i < px.length; i += 3) { const k = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4); n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n.values()].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0) / 6400;
}
/** Photographs only: no charts, slides or a lone speaker. A release with none of those gets no picture. */
async function picture(html) {
  const all = pictures(html).filter(([, c]) => worth(c) > -2 && !/附表|附圖|圖卡|手卡|投影片|簡報|場次表|海報|宣導圖/.test(c)).sort((a, b) => worth(b[1]) - worth(a[1]));
  for (const [url, caption] of all.slice(0, 6)) {
    try {
      const r = await fetch(new URL(url, MOI), { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const raw = Buffer.from(await r.arrayBuffer());
      if ((await flatness(raw)) > (worth(caption) >= 3 ? 0.5 : 0.32)) continue;
      const jpg = await sharp(raw).rotate().resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 72, mozjpeg: true }).toBuffer();
      return { img: readable(caption), jpg };
    } catch (e) { console.log(`picture skipped: ${url}: ${e.message}`); }
  }
  return {};
}

async function ministry() {
  const seen = new Map();
  for (let p = 1; p <= 40; p++) {
    const html = await page(`${MOI}News.aspx?n=4&sms=9009&page=${p}&PageSize=100`);
    const rows = [...html.matchAll(/<tr>\s*<td[^>]*data-title="日期"[\s\S]*?<\/tr>/g)].map(([r]) => {
      const c = [...r.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((x) => x[1]);
      return { id: /[?&;]s=(\d+)/.exec(c[2])?.[1], date: roc(plain(c[0])), unit: plain(c[1]), title: plain(c[2]) };
    }).filter((r) => r.id && r.date);
    const fresh = rows.filter((r) => !seen.has(r.id));
    fresh.forEach((r) => seen.set(r.id, r));
    if (!fresh.length || rows.every((r) => r.date < since)) break;
  }
  const all = [...seen.values()].filter((r) => r.date >= since);
  if (all.length < 100) throw new Error(`only ${all.length} ministry releases: the page has changed`);
  const kept = all.filter((r) => HOUSING.test(r.title) && !OTHER.test(r.title) && !/警|消防|移民|役政|空中|宗教|秘書|會計|國家公園/.test(r.unit));
  console.log(`ministry: ${all.length} since ${since}, ${kept.length} on housing`);
  if (process.env.SHOW) all.filter((r) => !kept.includes(r) && /國土|地政|住宅|營建/.test(r.unit)).forEach((r) => console.log('LEFT', r.date, r.unit, r.title));
  const out = [];
  for (let i = 0; i < kept.length; i += 4) {
    out.push(...(await Promise.all(kept.slice(i, i + 4).map(async (r) => {
      const html = await page(`${MOI}News_Content.aspx?n=4&s=${r.id}`);
      const text = paragraphs(between(html, '<div class="p">', '<div class="area-editor system-info"'));
      return { id: `moi-${r.id}`, date: r.date, org: '內政部', unit: r.unit, title: r.title, text, ...(await picture(html)) };
    }))));
    await sleep(150);
  }
  return out;
}
async function centralBank() {
  const html = await page(`${CBC}-1-60.html`);
  const rows = [...between(html, '<section class="lp">', '</section>').matchAll(/<a href="([^"]*\/cp-[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ url: m[1], raw: plain(m[2]) }));
  if (!rows.length) throw new Error('no central bank releases: the page has changed');
  const out = [];
  for (const r of rows) {
    const date = roc(r.raw);
    if (!date || date < since) continue;
    const body = await page(r.url);
    const text = paragraphs(between(body, '<section class="cp">', '</section>'));
    out.push({ id: `cbc-${/cp-\d+-(\d+)/.exec(r.url)[1]}`, date, org: '中央銀行', unit: '', title: r.raw.replace(/^[\d.]+\s*/, '').replace(/^「([\s\S]*)」新聞稿$/, '$1'), text });
  }
  console.log(`central bank: ${out.length}`);
  return out;
}

/** Every change of the bank's three policy rates: [effective date, 重貼現率, 擔保放款融通利率, 短期融通利率], newest first. */
async function policyRates() {
  const html = await page('https://www.cbc.gov.tw/tw/lp-640-1-1-60.html');
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((x) => plain(x[1])))
    .map((c) => [/(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(c[0] ?? ''), ...c.slice(1, 4).map(Number)])
    .filter((c) => c[0] && c.length === 4 && c.slice(1).every((v) => v > 0 && v < 20))
    .map(([d, ...v]) => [`${d[1]}-${d[2].padStart(2, '0')}-${d[3].padStart(2, '0')}`, ...v]);
  if (rows.length < 20) throw new Error(`only ${rows.length} policy rates: the page has changed`);
  console.log(`rates: ${rows.length}, ${JSON.stringify(rows.slice(0, 3))}`);
  return rows.sort((a, b) => b[0].localeCompare(a[0]));
}

const rates = await policyRates();
const items = [...(await ministry()), ...(await centralBank())].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
const empty = items.filter((x) => !x.text.length);
console.log(`${items.length} items, ${empty.length} without text`, empty.slice(0, 5).map((x) => x.id).join(' '));
for (const d of ['text', 'img']) mkdirSync(join(OUT, d), { recursive: true });
for (const { id, text } of items) writeFileSync(join(OUT, 'text', `${id}.json`), JSON.stringify(text));
for (const { id, jpg } of items) if (jpg) writeFileSync(join(OUT, 'img', `${id}.jpg`), jpg);
console.log(`${items.filter((x) => x.jpg).length} pictures`);
if (process.env.SHOW) for (const x of items) console.log('PIC', x.id, x.jpg?.length ?? '-', x.img ?? '');
writeFileSync(join(OUT, 'index.json'), JSON.stringify({ asOf: today, from: since, rates, items: items.map(({ text, jpg, ...x }) => x) }));
