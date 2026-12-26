#!/usr/bin/env node
/**
 * Official housing news for the free Taiwan housing app (hktw-free). Node 20+:  node scripts/update-tw-news.mjs OUTDIR [PREVDIR]
 *
 * PREVDIR is the last published output: releases already in it are not fetched again (except the last few days', which agencies
 * still correct), and a source that fails keeps what it had. `checked` in index.json says when each source last answered.
 *
 * All sources are under 政府資料開放授權條款第 1 版. Text and titles: the Ministry of Finance's 新聞稿 (data.gov.tw 8372) and the
 * Executive Yuan's 即時新聞 (6420), kept when the title is about homes, home loans or property tax. Titles and links only, as that
 * is all it gives: 政府入口網-政府新聞 (22112), for the cities; it lists the current day alone, so these add up run by run. The
 * Financial Supervisory Commission's feed (6040) refuses GitHub's servers and is left alone. The other two: the Ministry of the Interior's 新聞發布 (data.gov.tw 8650), kept when the title
 * names a housing subject, and the Central Bank's own list of real-estate credit press releases. Titles and text are the
 * agencies' own words, unchanged; attachments and the press contact's name and telephone are left out. One of the ministry's own
 * pictures is kept per release, made small (its site's 政府網站資料開放宣告 lets anyone adapt them with credit). Needs `sharp`.
 * Also the bank's own table of policy rates (央行貼放利率).
 * OUTDIR gets index.json: { asOf, rates, checked, items: [{ id, date, org, unit, title, img?, url? }] }, newest first, and
 * text/<id>.json: the paragraphs of each release, and img/<id>.jpg where `img` (the picture's caption, maybe '') is present.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const OUT = process.argv[2];
if (!OUT) throw new Error('usage: update-tw-news.mjs OUTDIR');
const PREV = process.argv[3];
const prev = PREV && existsSync(join(PREV, 'index.json')) ? JSON.parse(readFileSync(join(PREV, 'index.json'), 'utf8')) : { items: [], rates: [], checked: {} };
const YEARS = 2;
/** Releases this recent are fetched again in case the agency corrected them. */
const RECHECK_DAYS = 2;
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

const recent = new Date(Date.now() + 8 * 3600e3 - RECHECK_DAYS * 86400e3).toISOString().slice(0, 10);
/** A release published last time, with its text and picture, or undefined when it must be fetched. */
function known(id, title) {
  const x = prev.items.find((i) => i.id === id);
  if (!x || x.date >= recent || x.title !== title) return undefined;
  try {
    const text = JSON.parse(readFileSync(join(PREV, 'text', `${id}.json`), 'utf8'));
    return { ...x, text, ...(x.img === undefined ? {} : { jpg: readFileSync(join(PREV, 'img', `${id}.jpg`)) }) };
  } catch { return undefined; }
}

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
      const old = known(`moi-${r.id}`, r.title);
      if (old) return old;
      const html = await page(`${MOI}News_Content.aspx?n=4&s=${r.id}`);
      const text = paragraphs(between(html, '<div class="p">', '<div class="area-editor system-info"'));
      return { id: `moi-${r.id}`, date: r.date, org: '內政部', unit: r.unit, title: r.title, text, ...(await picture(html)) };
    }))));
    if (kept.slice(i, i + 4).some((r) => !known(`moi-${r.id}`, r.title))) await sleep(150);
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

/** For the two feeds with every subject in them: homes, home loans and the taxes on property. */
const PROPERTY = /房地|房屋|房東|房貸|住宅|社宅|住家|租屋|租金補貼|包租|不動產|實價|預售|建案|都更|都市更新|危老|老宅|老屋|公寓|大廈|購屋|換屋|成屋|土地|地價稅|契稅|遺產|贈與|青安/;
const NOT_PROPERTY = /股票|股權|保單|保險|債權|股東|宗教|現金解繳|安撫奶嘴|自行車|郵輪|颱風|豪雨|候鳥|綠能|養殖|辦公廳舍|營利事業|外僑|境外|罕見|金融信任|半導體|SEMICON|徵收土地|仲介 /;
const isProperty = (t) => PROPERTY.test(t) && !NOT_PROPERTY.test(t);
const tag = (s, t) => { const v = between(s, `<${t}>`, `</${t}>`).trim(); return v.startsWith('<![CDATA[') ? v.slice(9, -3) : v; };
/** The feeds run a release together on one line. Break it where a paragraph ended, or after a few sentences. */
function lines(s, atSpace) {
  if (atSpace) { const p = s.split(/(?<=[。！？：」）]) +/).filter(Boolean); if (p.length > 1) return p; }
  const out = [''];
  for (const x of s.split(/(?<=。)(?![」』）])/)) { if (out.at(-1).length > 110) out.push(''); out[out.length - 1] += x; }
  return out.map((x) => x.trim()).filter(Boolean);
}
async function finance() {
  const xml = await page('https://www.mof.gov.tw/Rss/384fb3077bb349ea973e7fc6f13b6974');
  const rows = [...xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map(([x]) => ({
    key: /cntId=(\w+)/.exec(tag(x, 'link'))?.[1], title: plain(tag(x, 'title')), body: plain(tag(x, 'description')),
    date: new Date(Date.parse(tag(x, 'pubDate')) + 8 * 3600e3).toISOString().slice(0, 10) }));
  if (rows.length < 100) throw new Error(`only ${rows.length} finance releases: the feed has changed`);
  const out = rows.filter((r) => r.key && r.date >= since && isProperty(r.title)).map((r) => ({
    id: `mof-${r.key}`, date: r.date, org: '財政部', unit: '', title: r.title,
    text: lines(r.body.replace(/\s*[（(]?\s*(?:附件[：:][^。]*?)?(?:新聞稿)?(?:聯絡人|聯絡單位|聯絡電話|撰稿人|提供單位)[\s\S]{0,240}$/, ''), true) }));
  console.log(`finance: ${rows.length}, ${out.length} on property`);
  return out;
}
async function executiveYuan() {
  const rows = JSON.parse((await page('https://www.ey.gov.tw/NewOpenData/JSON/154')).replace(/^\ufeff/, '')).map((r) => ({ date: roc(r['上版日期']), title: plain(r['標題']), body: plain(r['內容']) }));
  if (rows.length < 50) throw new Error(`only ${rows.length} Executive Yuan releases: the feed has changed`);
  const out = rows.filter((r) => r.date >= since && isProperty(r.title)).map((r) => ({
    id: `ey-${parseInt(createHash('sha1').update(r.date + r.title).digest('hex').slice(0, 10), 16)}`, date: r.date, org: '行政院', unit: '', title: r.title, text: lines(r.body) }));
  console.log(`executive yuan: ${rows.length}, ${out.length} on property`);
  return out;
}
const CITY = { 'gov.taipei': '臺北市政府', 'ntpc.gov.tw': '新北市政府', 'tycg.gov.tw': '桃園市政府', 'taichung.gov.tw': '臺中市政府', 'tainan.gov.tw': '臺南市政府', 'kcg.gov.tw': '高雄市政府', 'klcg.gov.tw': '基隆市政府', 'hccg.gov.tw': '新竹市政府', 'hsinchu.gov.tw': '新竹縣政府', 'miaoli.gov.tw': '苗栗縣政府', 'chcg.gov.tw': '彰化縣政府', 'nantou.gov.tw': '南投縣政府', 'yunlin.gov.tw': '雲林縣政府', 'chiayi.gov.tw': '嘉義市政府', 'cyhg.gov.tw': '嘉義縣政府', 'pthg.gov.tw': '屏東縣政府', 'e-land.gov.tw': '宜蘭縣政府', 'hl.gov.tw': '花蓮縣政府', 'taitung.gov.tw': '臺東縣政府', 'penghu.gov.tw': '澎湖縣政府', 'kinmen.gov.tw': '金門縣政府', 'matsu.gov.tw': '連江縣政府' };
/** City releases: title and address on the city's own site. Today's from the portal, earlier ones from the last output. */
async function cities() {
  const rows = JSON.parse((await page('https://www.gov.tw/govnews.json')).replace(/^\ufeff/, ''));
  if (!Array.isArray(rows) || rows.some((r) => !r.title || !r.sourcelink)) throw new Error('the portal feed has changed');
  const now = rows.map((r) => {
    const url = decode(r.sourcelink); const host = URL.canParse(url) ? new URL(url).hostname : '';
    const org = CITY[Object.keys(CITY).find((h) => host === h || host.endsWith(`.${h}`))];
    const d = r.createdate ?? '';
    return { id: `gov-${parseInt(createHash('sha1').update(url).digest('hex').slice(0, 10), 16)}`, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, org, unit: '', title: plain(r.title), url };
  }).filter((r) => r.org && /^https?:/.test(r.url) && /^\d{4}-\d\d-\d\d$/.test(r.date) && isProperty(r.title) && !OTHER.test(r.title));
  const ids = new Set(now.map((r) => r.id));
  const out = [...now, ...prev.items.filter((x) => x.id.startsWith('gov-') && x.date >= since && !ids.has(x.id))];
  console.log(`cities: ${rows.length} on the portal, ${now.length} on property, ${out.length} kept`);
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

const stamp = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const checked = {};
/** A source that fails keeps what was published last time, with its old time; with nothing to keep, the run fails. */
async function source(name, get, kept) {
  try { const v = await get(); checked[name] = stamp; return v; } catch (e) {
    if (!kept.length) throw e;
    console.log(`::warning::${name} kept from last time: ${e.message}`);
    checked[name] = prev.checked?.[name] ?? prev.asOf;
    return kept;
  }
}
const before = (p) => prev.items.filter((x) => x.id.startsWith(p) && x.date >= since).map((x) => {
  if (x.url) return x;
  return { ...x, text: JSON.parse(readFileSync(join(PREV, 'text', `${x.id}.json`), 'utf8')), ...(x.img === undefined ? {} : { jpg: readFileSync(join(PREV, 'img', `${x.id}.jpg`)) }) };
});
const rates = await source('rates', policyRates, prev.rates);
const items = [
  ...(await source('內政部', ministry, before('moi-'))), ...(await source('中央銀行', centralBank, before('cbc-'))),
  // New here: until they have been published once there is nothing to keep, and they must not stop the first two.
  ...(await source('財政部', finance, before('mof-')).catch((e) => (console.log(`::warning::財政部: ${e.message}`), []))),
  ...(await source('行政院', executiveYuan, before('ey-')).catch((e) => (console.log(`::warning::行政院: ${e.message}`), []))),
  ...(await source('縣市政府', cities, before('gov-')).catch((e) => (console.log(`::warning::縣市政府: ${e.message}`), []))),
].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
const empty = items.filter((x) => !x.url && !x.text.length);
console.log(`${items.length} items, ${empty.length} without text`, empty.slice(0, 5).map((x) => x.id).join(' '));
for (const d of ['text', 'img']) mkdirSync(join(OUT, d), { recursive: true });
for (const { id, text } of items) if (text) writeFileSync(join(OUT, 'text', `${id}.json`), JSON.stringify(text));
for (const { id, jpg } of items) if (jpg) writeFileSync(join(OUT, 'img', `${id}.jpg`), jpg);
console.log(`${items.filter((x) => x.jpg).length} pictures`);
if (process.env.SHOW) for (const x of items) console.log('PIC', x.id, x.jpg?.length ?? '-', x.img ?? '');
writeFileSync(join(OUT, 'index.json'), JSON.stringify({ asOf: today, from: since, checked, rates, items: items.map(({ text, jpg, ...x }) => x) }));
