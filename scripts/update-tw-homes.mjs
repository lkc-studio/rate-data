#!/usr/bin/env node
/**
 * Taiwan housing data for the free app (hktw-free). Node 20+.
 *   node scripts/update-tw-homes.mjs OUTDIR [PREVDIR]
 *
 * Everything is open government data under 政府資料開放授權條款第 1 版:
 *  - 實價登錄 (Ministry of the Interior): _a.csv sales, _b.csv pre-sales, _c.csv rentals, one file per city;
 *  - 建物所有權登記 (data.gov.tw 13898): buildings registered for the first time, transferred by sale and passed on by inheritance, per city and month.
 *  - 公寓大廈管理組織報備清冊 (eight cities): community names, see tw-communities.mjs.
 *
 * OUTDIR gets summary.json, city/<code>.json, months/<code>.json (each month by district), deals/<code>/<district no>.json and, for land sold
 * without a building in the last year, land/<code>/<district>.json. Parking spaces, offices, shops and factories sold go to
 * more/<code>/<district>.json; more/<code>.json counts all of these by district. The workflow publishes them as a
 * single-commit branch (tw-homes), so the many small files never build up history on main.
 *
 * 新成屋 = a sale within two years of completion; every other sale is 中古屋. The ministry does not mark who sold,
 * so this is an estimate and the app says so.
 * Months more than a year old are kept from the previous run (PREVDIR); the first run loads five years to fill them.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRegisters, nameHomes } from './tw-communities.mjs';

const [OUT, PREV] = process.argv.slice(2);
if (!OUT) throw new Error('usage: update-tw-homes.mjs OUTDIR [PREVDIR]');
const PING = 0.3025;
const YEARS = 5;
const CITIES = {
  a: '臺北市', f: '新北市', h: '桃園市', b: '臺中市', d: '臺南市', e: '高雄市',
  c: '基隆市', o: '新竹市', j: '新竹縣', k: '苗栗縣', n: '彰化縣', m: '南投縣', p: '雲林縣',
  i: '嘉義市', q: '嘉義縣', t: '屏東縣', g: '宜蘭縣', u: '花蓮縣', v: '臺東縣', x: '澎湖縣', w: '金門縣', z: '連江縣',
};

/** Split CSV text into rows, honouring quoted fields (which may hold commas or newlines). */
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

const num = (s) => {
  const v = Number(String(s ?? '').replace(/,/g, '').trim());
  return Number.isFinite(v) ? v : 0;
};
/** "1151203" (ROC year 115) → "2026-12-03"; anything malformed → null. */
function rocDate(s) {
  const m = /^(\d{2,3})(\d{2})(\d{2})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const y = Number(m[1]) + 1911;
  if (y < 2000 || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${y}-${m[2]}-${m[3]}`;
}
/** Full-width digits and letters (３１巷) → ASCII (31巷). */
const halfWidth = (s) => s.replace(/[０-９Ａ-Ｚａ-ｚ－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const r0 = (v) => (v == null ? null : Math.round(v));
const now8 = () => new Date(Date.now() + 8 * 3600e3);
const today = now8().toISOString().slice(0, 10);
const daysAgo = (d) => new Date(now8().getTime() - d * 86400e3).toISOString().slice(0, 10);
const from3 = daysAgo(92);
const from12 = daysAgo(366);

/** Completion date → days (null when missing or malformed). Accepts 1050315, 990315 and 10503. */
function builtDate(s) {
  const t = String(s ?? '').trim();
  const full = t.length <= 5 ? `${t}15` : t;
  return /^\d{6,7}$/.test(full) ? rocDate(full) ?? oldRoc(full) : null;
}
/** Same as rocDate, for buildings completed before 2000. */
function oldRoc(s) {
  const m = /^(\d{2,3})(\d{2})(\d{2})$/.exec(s);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  const y = Number(m[1]) + 1911;
  return y >= 1900 ? `${y}-${m[2]}-${m[3]}` : null;
}
/** 住宅大樓(11層含以上有電梯) → 大樓 and so on. */
const TYPES = [['住宅大樓', '大樓'], ['華廈', '華廈'], ['公寓', '公寓'], ['透天', '透天厝'], ['套房', '套房']];
const typeOf = (s) => TYPES.find(([k]) => s.includes(k))?.[1] ?? '其他';

function readRows(dir, file, rent) {
  const path = join(dir, file);
  if (!existsSync(path)) return [];
  const rows = parseCsv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (rows.length < 3) return [];
  const h = rows[0].map((s) => s.trim());
  const col = (...names) => names.map((n) => h.indexOf(n)).find((i) => i >= 0) ?? -1;
  const C = {
    dist: col('鄉鎮市區'), target: col('交易標的'), addr: col('土地位置建物門牌'), date: col('租賃年月日', '交易年月日'), type: col('建物型態'), use: col('主要用途'),
    area: col('建物總面積平方公尺', '建物移轉總面積平方公尺'), total: col('總額元', '總價元'), unit: col('單價元平方公尺'), floor: col('租賃層次', '移轉層次'), floors: col('總樓層數'),
    built: col('建築完成年月'), note: col('備註'), rooms: col('建物現況格局-房'), halls: col('建物現況格局-廳'), baths: col('建物現況格局-衛'), project: col('建案名稱'), cancel: col('解約情形'), form: col('出租型態'), park: col('車位總價元'), id: col('編號'),
  };
  if (C.dist < 0 || C.total < 0 || C.date < 0) throw new Error(`${file}: unexpected header ${h.slice(0, 10).join(',')}`);
  const at = (r, k) => (C[k] >= 0 ? String(r[C[k]] ?? '').trim() : '');
  const out = [];
  for (const r of rows.slice(2)) {
    if (r.length < h.length - 2) continue;
    const use = at(r, 'use'), type = at(r, 'type'), note = at(r, 'note'), target = at(r, 'target');
    if (rent ? target && !/建物|房屋/.test(target) : !target.includes('建物')) continue;
    if (use && !use.includes('住')) continue;
    if (/車位|工廠|廠辦|倉庫|店面|辦公/.test(type)) continue;
    if (/親友|員工|特殊關係|共有人|二親等|瑕疵|凶宅|毛胚/.test(note)) continue;
    if (at(r, 'cancel')) continue;
    const date = rocDate(at(r, 'date'));
    const total = num(at(r, 'total'));
    const ping = num(at(r, 'area')) * PING;
    if (!date || !total || date > today) continue;
    const row = {
      date, dist: at(r, 'dist'), addr: halfWidth(at(r, 'addr')), type: typeOf(type), ping, floor: at(r, 'floor').split('，')[0], floors: at(r, 'floors'),
      rooms: num(at(r, 'rooms')), halls: num(at(r, 'halls')), baths: num(at(r, 'baths')), project: halfWidth(at(r, 'project')), id: at(r, 'id'), day: builtDate(at(r, 'built')), park: num(at(r, 'park')) > 0 || target.includes('車位'),
    };
    if (rent) {
      if (total < 1000 || total > 2_000_000) continue;
      out.push({ ...row, rent: total, form: at(r, 'form') });
      continue;
    }
    const unit = num(at(r, 'unit')) / PING / 10_000;
    if (unit < 1 || unit > 500) continue;
    const built = builtDate(at(r, 'built'));
    const age = built ? (Date.parse(date) - Date.parse(built)) / (365.25 * 86400e3) : null;
    out.push({ ...row, total: total / 10_000, unit, built: built ? Number(built.slice(0, 4)) : null, age });
  }
  return out;
}

/**
 * Land sold on its own (交易標的 = 土地), from the same files: total and unit price as filed, only changed from 元/m² to 萬/坪. Deals the filer marked
 * as between relatives, staff and so on are left out, as for homes. part = the note says only a share of the land was sold.
 */
function readLand(dir, file) {
  const path = join(dir, file);
  if (!existsSync(path)) return [];
  const rows = parseCsv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (rows.length < 3) return [];
  const h = rows[0].map((s) => s.trim());
  const need = ['鄉鎮市區', '交易標的', '土地位置建物門牌', '土地移轉總面積平方公尺', '都市土地使用分區', '非都市土地使用分區', '非都市土地使用編定', '交易年月日', '交易筆棟數', '總價元', '單價元平方公尺', '備註', '編號'];
  const C = need.map((n) => h.indexOf(n));
  if (C.includes(-1)) throw new Error(`${file}: no ${need.filter((_, i) => C[i] < 0).join(' ')}`);
  const out = [];
  for (const r of rows.slice(2)) {
    if (r.length < h.length - 2) continue;
    const [dist, target, addr, area, urban, zone, use, day, count, total, unit, note, id] = C.map((i) => String(r[i] ?? '').trim());
    if (target !== '土地' || /親友|員工|特殊關係|共有人|二親等/.test(note)) continue;
    const date = rocDate(day);
    if (!date || date > today || !num(total) || !num(area)) continue;
    out.push({
      date, dist, addr: halfWidth(addr), total: num(total) / 10_000, unit: num(unit) / PING / 10_000, ping: num(area) * PING,
      zone: halfWidth(urban || [zone, use].filter(Boolean).join('・')), lots: Number(/土地(\d+)/.exec(halfWidth(count))?.[1] ?? 0), part: /持分|應有部分/.test(note), id,
    });
  }
  return out;
}

/**
 * What is sold besides homes and bare land: [key, test on 交易標的, 建物型態 and 主要用途]. The register's building types hardly ever say shop or office
 * (a handful a year), so its 主要用途 (registered use) decides; a unit whose use includes living there stays a home.
 */
const built = (test) => (target, type, use) => target.includes('建物') && !use.includes('住') && test(type, use);
const MORE = [
  ['park', (target) => target === '車位'],
  ['plant', built((type, use) => /工廠|廠辦|倉庫/.test(type) || /工業|工商|工廠|廠房|廠辦|倉/.test(use))],
  ['office', built((type, use) => type.includes('辦公') || /辦公|事務所|商辦/.test(use))],
  ['shop', built((type, use) => type.includes('店面') || /商業|店[鋪舖]|零售|市場|餐/.test(use))],
];
/** Every registered use met that is not living, for the log: shows at once when the ministry words one differently. */
const KINDS_SEEN = new Map();
function readMore(dir, file) {
  const path = join(dir, file);
  if (!existsSync(path)) return [];
  const rows = parseCsv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (rows.length < 3) return [];
  const h = rows[0].map((s) => s.trim());
  const need = ['鄉鎮市區', '交易標的', '土地位置建物門牌', '交易年月日', '移轉層次', '總樓層數', '建物型態', '主要用途', '建築完成年月', '建物移轉總面積平方公尺', '總價元', '單價元平方公尺', '車位類別', '車位移轉總面積平方公尺', '備註', '編號'];
  const C = need.map((n) => h.findIndex((x) => x.replace('(', '').replace(')', '') === n));
  if (C.includes(-1)) throw new Error(`${file}: no ${need.filter((_, i) => C[i] < 0).join(' ')} in ${h.join(',')}`);
  const out = [];
  for (const r of rows.slice(2)) {
    if (r.length < h.length - 2) continue;
    const [dist, target, addr, day, floor, floors, type, use, done, area, total, unit, park, parkArea, note, id] = C.map((i) => String(r[i] ?? '').trim());
    if (target.includes('建物') && !use.includes('住')) KINDS_SEEN.set(use, (KINDS_SEEN.get(use) ?? 0) + 1);
    const kind = MORE.find(([, test]) => test(target, type, use))?.[0];
    if (!kind || /親友|員工|特殊關係|共有人|二親等/.test(note)) continue;
    const date = rocDate(day);
    if (!date || date > today || !num(total)) continue;
    out.push({
      kind, date, dist, addr: halfWidth(addr), total: num(total) / 10_000, unit: num(unit) / PING / 10_000, ping: num(kind === 'park' ? parkArea || area : area) * PING,
      type: kind === 'park' ? halfWidth(park) : [type.replace(/[(（].*/, '').replace('其他', ''), halfWidth(use)].filter(Boolean).join('・'), floor: floor.split('，')[0], floors, built: builtDate(done), day: builtDate(done), id,
    });
  }
  return out;
}
/** Zoned or designated for industry: 工業區 in a city plan, 工業區 or 丁種建築用地 outside one. */
const forIndustry = (zone) => /^工$|工業|丁種建築/.test(zone);

const DIRS = [];
function pooled(code, kind) {
  const seen = new Set();
  const out = [];
  for (const dir of DIRS)
    for (const x of readRows(dir, `${code}_lvr_land_${kind}.csv`, kind === 'c')) {
      const k = x.id || `${x.date}|${x.addr}|${x.total ?? x.rent}|${x.floor}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(x);
    }
  return out;
}

const group = (list, key) => {
  const m = new Map();
  for (const x of list) {
    const k = key(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
};
/** [count, median 萬/坪, median total 萬] */
const sale = (l) => [l.length, r1(median(l.map((x) => x.unit))), r0(median(l.map((x) => x.total)))];
/** [count, median NT$ a month, median NT$/坪] for whole homes */
const rental = (l) => {
  const w = l.filter((x) => !x.form || x.form.includes('整'));
  return [w.length, r0(median(w.map((x) => x.rent))), r0(median(w.filter((x) => x.ping >= 3).map((x) => x.rent / x.ping)))];
};
const isNew = (x) => x.age !== null && x.age < 2;
const kinds = (S, P, R) => ({ used: sale(S.filter((x) => !isNew(x))), fresh: sale(S.filter(isNew)), pre: sale(P), rent: rental(R) });
const windows = (S, P, R) => {
  const in3 = (x) => x.date >= from3, in12 = (x) => x.date >= from12;
  return { m3: kinds(S.filter(in3), P.filter(in3), R.filter(in3)), y1: kinds(S.filter(in12), P.filter(in12), R.filter(in12)) };
};
/** One row a month: [YYYY-MM, used n, used 萬/坪, new n, new 萬/坪, pre n, pre 萬/坪] */
function monthly(S, P) {
  const months = [...new Set([...S, ...P].map((x) => x.date.slice(0, 7)))].sort();
  const s = group(S, (x) => x.date.slice(0, 7)), p = group(P, (x) => x.date.slice(0, 7));
  return months.map((m) => {
    const a = s.get(m) ?? [], u = a.filter((x) => !isNew(x)), f = a.filter(isNew), b = p.get(m) ?? [];
    return [m, ...sale(u).slice(0, 2), ...sale(f).slice(0, 2), ...sale(b).slice(0, 2)];
  });
}
/** Fresh months win; older ones come from the previous run. */
function mergeSeries(prev, next, since) {
  const m = new Map((prev ?? []).filter((r) => r[0] < since).map((r) => [r[0], r]));
  for (const r of next) if (r[0] >= since) m.set(r[0], r);
  return [...m.values()].sort((a, b) => a[0].localeCompare(b[0])).slice(-YEARS * 12 - 1);
}
/** month → [district, used n, used 萬/坪 (null under 3 deals), new n, pre n], most deals first */
function byDistrict(S, P) {
  const out = {};
  const p = group(P, (x) => x.date.slice(0, 7));
  const s = group(S, (x) => x.date.slice(0, 7));
  for (const m of new Set([...s.keys(), ...p.keys()])) {
    const a = group(s.get(m) ?? [], (x) => x.dist), b = group(p.get(m) ?? [], (x) => x.dist);
    out[m] = [...new Set([...a.keys(), ...b.keys()])].filter(Boolean).map((d) => {
      const l = a.get(d) ?? [], u = l.filter((x) => !isNew(x));
      return [d, u.length, u.length >= 3 ? r1(median(u.map((x) => x.unit))) : null, l.length - u.length, b.get(d)?.length ?? 0];
    }).sort((x, y) => y[1] + y[3] + y[4] - (x[1] + x[3] + x[4]));
  }
  return out;
}
/** Same rule as mergeSeries, for the by-district months; only months the city series shows are kept. */
function mergeMonths(prev, next, since, series) {
  const out = {};
  for (const [m] of series) {
    const v = m < since ? prev?.[m] : next[m];
    if (v) out[m] = v;
  }
  return out;
}
const TOTALS = [500, 1000, 1500, 2000, 3000, 5000];
/** Homes sold in the last year by total price band (萬): counts below 500, 500–1000, … 5000 and over. */
const bands = (l) => {
  const out = Array(TOTALS.length + 1).fill(0);
  for (const x of l) out[TOTALS.filter((t) => x.total >= t).length]++;
  return out;
};
const AGES = [5, 10, 20, 30, 40];
const ageBands = (l) => {
  const g = group(l.filter((x) => x.age !== null), (x) => AGES.filter((a) => x.age >= a).length);
  return Array.from({ length: AGES.length + 1 }, (_, i) => sale(g.get(i) ?? []));
};

function seasons(n) {
  const d = now8();
  let y = d.getUTCFullYear() - 1911, q = Math.floor(d.getUTCMonth() / 3) + 1;
  return Array.from({ length: n }, () => {
    const s = `${y}S${q}`;
    if (--q === 0) { q = 4; y--; }
    return s;
  });
}
const curl = (url, file, max = 300) => execFileSync('curl', ['-fsSL', '--retry', '3', '--max-time', String(max), '-A', 'Mozilla/5.0 (rate-data updater)', '-o', file, url], { stdio: ['ignore', 'ignore', 'inherit'] });
function zip(url, label) {
  const dir = mkdtempSync(join(tmpdir(), `lvr-${label}-`));
  try {
    curl(url, join(dir, 'z.zip'));
    execFileSync('unzip', ['-q', '-o', join(dir, 'z.zip'), '-d', dir], { stdio: 'ignore' });
    rmSync(join(dir, 'z.zip'));
    DIRS.push(dir);
    return true;
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return false;
  }
}

const readPrev = (f) => {
  try { return JSON.parse(readFileSync(join(PREV, f), 'utf8')); } catch { return null; }
};
const write = (f, v) => {
  mkdirSync(join(OUT, f, '..'), { recursive: true });
  writeFileSync(join(OUT, f), JSON.stringify(v));
};

const LVR = 'https://plvr.land.moi.gov.tw';
const prevSummary = PREV ? readPrev('summary.json') : null;
// Five years again when the by-district months are not there yet.
const nSeasons = prevSummary?.series?.length >= 24 && readPrev('months/a.json') ? 6 : YEARS * 4 + 1;
if (!zip(`${LVR}/Download?type=zip&fileName=lvr_landcsv.zip`, 'now')) throw new Error('current release unavailable');
const missing = seasons(nSeasons).filter((s) => !zip(`${LVR}/DownloadSeason?season=${s}&type=zip&fileName=lvr_landcsv.zip`, s));
console.log('seasons', nSeasons, 'missing', missing.join(' ') || 'none');
// The running season is not published as a whole: add its earlier ten-day releases.
for (const s of missing.slice(0, 1)) {
  const y = Number(s.slice(0, -2)) + 1911, q = Number(s.slice(-1));
  for (let m = (q - 1) * 3 + 1; m <= q * 3; m++)
    for (const day of ['01', '11', '21']) {
      const stamp = `${y}${String(m).padStart(2, '0')}${day}`;
      if (stamp < today.replace(/-/g, '')) console.log('release', stamp, zip(`${LVR}/DownloadHistory?type=history&fileName=${stamp}`, stamp) ? 'ok' : 'not available');
    }
}
// Months from here on are complete enough in this run's files to replace the stored ones.
const since = nSeasons > 6 ? '2000-01' : from12.slice(0, 7);

const registers = await loadRegisters(parseCsv, CITIES, (code) => (PREV ? readPrev(`communities/${code}.json`) : null));
/** Pre-sale projects as filed (branch tw-presale). Without them homes are still named, only by fewer rules. */
async function projectsOf(code) {
  try {
    const res = await fetch(`https://raw.githubusercontent.com/lkc-studio/rate-data/tw-presale/${code}.json`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()).projects ?? [];
  } catch (e) { console.warn('projects', code, 'failed:', String(e)); return []; }
}
const named = {};
const all = { S: [], P: [], R: [] };
const cities = [];
let latest = '';
for (const [code, name] of Object.entries(CITIES)) {
  const S = pooled(code, 'a'), P = pooled(code, 'b'), R = pooled(code, 'c').filter((x) => x.date >= from12);
  if (S.length + P.length === 0) continue;
  const old = PREV ? readPrev(`city/${code}.json`) : null;
  const yS = S.filter((x) => x.date >= from12), yP = P.filter((x) => x.date >= from12);
  const extraDeals = new Map();
  for (const dir of DIRS) for (const x of readMore(dir, `${code}_lvr_land_a.csv`)) if (x.date >= from12 && x.dist) extraDeals.set(x.id || `${x.date}|${x.addr}|${x.total}|${x.floor}`, x);
  if (registers[code]) {
    write(`communities/${code}.json`, registers[code]);
    named[code] = nameHomes(registers[code], name, [...yS, ...R], await projectsOf(code), [...extraDeals.values()].filter((x) => x.kind === 'park'));
    console.log('named', name, JSON.stringify(named[code]));
  }
  const g = { S: group(yS, (x) => x.dist), P: group(yP, (x) => x.dist), R: group(R, (x) => x.dist) };
  const names = [...new Set([...g.S.keys(), ...g.P.keys(), ...g.R.keys()])].filter(Boolean)
    .sort((a, b) => (g.S.get(b)?.length ?? 0) - (g.S.get(a)?.length ?? 0) || a.localeCompare(b));
  const newest = (a, b) => b.date.localeCompare(a.date);
  const strip = (a, d) => a.replace(name, '').replace(d, '');
  const districts = names.map((d, i) => {
    const s = g.S.get(d) ?? [], p = g.P.get(d) ?? [], r = g.R.get(d) ?? [];
    write(`deals/${code}/${i}.json`, {
      name: d,
      // [date, address, type, total 萬, 萬/坪, 坪, floor, floors, rooms, built year, 1 = 新成屋, 1 = with parking, community or '', 廳, 衛]
      sales: s.sort(newest).map((x) => [x.date, strip(x.addr, d), x.type, r0(x.total), r1(x.unit), r1(x.ping), x.floor, x.floors, x.rooms || 0, x.built, isNew(x) ? 1 : 0, x.park ? 1 : 0, x.com ?? '', x.halls || 0, x.baths || 0]),
      // [date, project or address, type, total 萬, 萬/坪, 坪, floor, rooms, 廳, 衛, 1 = with parking]
      pre: p.sort(newest).map((x) => [x.date, x.project || strip(x.addr, d), x.type, r0(x.total), r1(x.unit), r1(x.ping), x.floor, x.rooms || 0, x.halls || 0, x.baths || 0, x.park ? 1 : 0]),
      // [date, address, form or type, NT$ a month, 坪, floor, rooms, community or '', 廳, 衛, 1 = with parking]
      rents: r.sort(newest).map((x) => [x.date, strip(x.addr, d), x.form || x.type, r0(x.rent), r1(x.ping), x.floor, x.rooms || 0, x.com ?? '', x.halls || 0, x.baths || 0, x.park ? 1 : 0]),
    });
    return { name: d, ...windows(s, p, r) };
  });
  const land = new Map();
  for (const dir of DIRS) for (const x of readLand(dir, `${code}_lvr_land_a.csv`)) if (x.date >= from12 && x.dist) land.set(x.id || `${x.date}|${x.addr}|${x.total}`, x);
  const L = group([...land.values()], (x) => x.dist);
  // [date, land section and lot, 萬, 萬/坪 as filed (0 = none), 坪, zoning, number of lots, 1 = a share only]
  for (const [d, l] of L) write(`land/${code}/${d}.json`, l.sort(newest).map((x) => [x.date, strip(x.addr, d), r1(x.total), Math.round(x.unit * 100) / 100, r1(x.ping), x.zone, x.lots, x.part ? 1 : 0]));
  const M = group([...extraDeals.values()], (x) => x.dist);
  // [date, address, type (of parking space or building), 萬, 萬/坪 as filed (0 = none), 坪 (0 = not given), floor, floors, year built or 0]; parking spaces also end with their community or ''
  for (const [d, l] of M) {
    const by = group(l.sort(newest), (x) => x.kind);
    write(`more/${code}/${d}.json`, Object.fromEntries(MORE.map(([k]) => [k, (by.get(k) ?? []).map((x) => [x.date, strip(x.addr, d), x.type, r1(x.total), Math.round(x.unit * 100) / 100, r1(x.ping), x.floor, x.floors, x.built ? Number(x.built.slice(0, 4)) : 0, ...(k === 'park' ? [x.com ?? ''] : [])])])));
  }
  const tally = {};
  for (const [d, l] of L) Object.assign((tally[d] ??= {}), { land: l.length, plot: l.filter((x) => forIndustry(x.zone)).length });
  for (const [d, l] of M) for (const x of l) { const t = (tally[d] ??= {}); t[x.kind] = (t[x.kind] ?? 0) + 1; }
  write(`more/${code}.json`, { asOf: today, from: from12, to: [...land.values(), ...extraDeals.values()].map((x) => x.date).sort().at(-1) ?? '', districts: tally });
  const sum = (k) => Object.values(tally).reduce((a, t) => a + (t[k] ?? 0), 0);
  console.log('more', name, ['land', 'plot', ...MORE.map(([k]) => k)].map((k) => `${k} ${sum(k)}`).join(', '), JSON.stringify(MORE.map(([k]) => [...extraDeals.values()].find((x) => x.kind === k) ?? null)).slice(0, 700));
  const projects = [...group(yP.filter((x) => x.project), (x) => `${x.dist}|${x.project}`).values()]
    .map((l) => [l[0].project, l[0].dist, ...sale(l), l.map((x) => x.date).sort().at(-1)]).sort((a, b) => b[2] - a[2]).slice(0, 100);
  const types = [...group(yS, (x) => x.type)].map(([k, l]) => [k, ...sale(l)]).filter((x) => x[0] !== '其他').sort((a, b) => b[1] - a[1]);
  const series = mergeSeries(old?.series, monthly(S, P), since);
  write(`city/${code}.json`, { code, name, districts, projects, types, ages: ageBands(yS), bands: bands(yS), series });
  write(`months/${code}.json`, mergeMonths(old ? readPrev(`months/${code}.json`) : null, byDistrict(S, P), since, series));
  cities.push({ code, name, ...windows(yS, yP, R) });
  for (const x of [...S, ...P]) if (x.date > latest) latest = x.date;
  // Keep only what the national figures need.
  const slim = (x) => ({ date: x.date, unit: x.unit, total: x.total, age: x.age, type: x.type, rent: x.rent, ping: x.ping, form: x.form });
  for (const x of S) all.S.push(slim(x));
  for (const x of P) all.P.push(slim(x));
  for (const x of R) all.R.push(slim(x));
}
console.log('kinds', JSON.stringify([...KINDS_SEEN].sort((a, b) => b[1] - a[1]).slice(0, 60)));
if (cities.length < 15) throw new Error(`only ${cities.length} cities`);
const yS = all.S.filter((x) => x.date >= from12);

/** Tries one extra official source; the housing figures never depend on it. */
async function extra(label, fn, fallback) {
  try {
    const v = await fn();
    console.log(label, 'ok', JSON.stringify(v).slice(0, 300));
    return v;
  } catch (e) {
    console.warn(label, 'failed:', String(e).slice(0, 300));
    return fallback ?? null;
  }
}

const get = async (url) => {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (rate-data updater)' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { type: res.headers.get('content-type'), text: new TextDecoder('utf-8').decode(buf), size: buf.length };
};
/** city → [[YYYY-MM, 第一次登記 (new buildings), 買賣 (transferred by sale), 繼承 (passed on by inheritance)]], five years; 'all' is the whole country. */
const registrations = await extra('registrations', async () => {
  const y = now8().getUTCFullYear() - 1911;
  const r = await get(`https://statis.moi.gov.tw/micst/webMain.aspx?sys=220&kind=21&type=1&funid=c0510302&cycle=41&outmode=12&utf=1&compmode=0&outkind=3&fldlst=11&codspc0=0,2,3,2,6,1,9,1,12,1,15,16,&codspc1=0,14,&ym=${y - YEARS}01&ymt=${y}12`);
  const by = {};
  for (const [label, n] of parseCsv(r.text)) {
    const m = /^(\d{3})年\s*(\d{1,2})月\/\s*([^/]+)\/\s*(所有權第一次登記|買賣|繼承)$/.exec((label ?? '').trim());
    if (!m) continue; // yearly totals and other kinds of registration
    const code = m[3].trim() === '區域別總計' ? 'all' : Object.entries(CITIES).find(([, v]) => v === m[3].trim())?.[0];
    if (!code) continue;
    const ym = `${Number(m[1]) + 1911}-${m[2].padStart(2, '0')}`;
    const row = ((by[code] ??= {})[ym] ??= [ym, 0, 0, 0]);
    row[{ 所有權第一次登記: 1, 買賣: 2, 繼承: 3 }[m[4]]] = num(n);
  }
  const out = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Object.values(v).sort((a, b) => a[0].localeCompare(b[0]))]));
  if (!(out.all?.length >= 12) || !(out.all.at(-1)[2] > 0) || !(out.all.at(-1)[3] > 0)) throw new Error('unexpected registration file');
  return out;
}, prevSummary?.registrations);
const summary = {
  asOf: today, latest, windows: { m3: from3, y1: from12 },
  source: '內政部不動產成交案件實際資訊、內政部建物所有權登記（政府資料開放授權條款第 1 版）',
  nation: { ...windows(yS, all.P.filter((x) => x.date >= from12), all.R), types: [...group(yS, (x) => x.type)].map(([k, l]) => [k, ...sale(l)]).filter((x) => x[0] !== '其他').sort((a, b) => b[1] - a[1]), ages: ageBands(yS), bands: bands(yS) },
  series: mergeSeries(prevSummary?.series, monthly(all.S, all.P), since),
  cities, registrations,
  // Cities whose records carry community names
  communities: Object.keys(named),
};
write('summary.json', summary);
console.log('nation', JSON.stringify(summary.nation.m3), 'months', summary.series.length, summary.series[0], summary.series.at(-2), 'latest', latest);
for (const c of cities) console.log(c.name, JSON.stringify(c.m3));
