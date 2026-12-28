#!/usr/bin/env node
/**
 * Every registered home sale and pre-sale of the last five years, by district, for the free Taiwan housing app (hktw-free).
 * Node 20+:  node --max-old-space-size=6000 scripts/update-tw-history.mjs OUTDIR
 *
 * 實價登錄 (Ministry of the Interior, 政府資料開放授權條款第 1 版): season files plus the running ten-day releases, read by the same rules as
 * update-tw-homes.mjs (homes only, without deals the ministry's note marks as special, and without cancelled pre-sales).
 * OUTDIR gets index.json, sale/<year>/<city code>/<district>.json and pre/<city code>/<district>.json (all years together, so a
 * project's deals load as one file). Rows are newest first; nothing is worked out beyond units (萬, 坪), the community name (by the rules of
 * tw-communities.mjs, from the registers update-tw-homes keeps on branch tw-homes) and whether a home was sold within two years of completion.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nameHomes } from './tw-communities.mjs';

const OUT = process.argv[2];
if (!OUT) throw new Error('usage: update-tw-history.mjs OUTDIR');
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
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const r0 = (v) => (v == null ? null : Math.round(v));
const now8 = () => new Date(Date.now() + 8 * 3600e3);
const today = now8().toISOString().slice(0, 10);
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


const write = (f, v) => {
  mkdirSync(join(OUT, f, '..'), { recursive: true });
  writeFileSync(join(OUT, f), JSON.stringify(v));
};
const LVR = 'https://plvr.land.moi.gov.tw';
if (!zip(`${LVR}/Download?type=zip&fileName=lvr_landcsv.zip`, 'now')) throw new Error('current release unavailable');
const all = seasons(YEARS * 4 + 4);
const missing = all.filter((s) => !zip(`${LVR}/DownloadSeason?season=${s}&type=zip&fileName=lvr_landcsv.zip`, s));
console.log('seasons', all.length, 'missing', missing.join(' ') || 'none');
if (missing.length > 2) throw new Error('too many seasons missing');
for (const s of missing.slice(0, 1)) {
  const y = Number(s.slice(0, -2)) + 1911, q = Number(s.slice(-1));
  for (let m = (q - 1) * 3 + 1; m <= q * 3; m++)
    for (const day of ['01', '11', '21']) {
      const stamp = `${y}${String(m).padStart(2, '0')}${day}`;
      if (stamp < today.replace(/-/g, '')) zip(`${LVR}/DownloadHistory?type=history&fileName=${stamp}`, stamp);
    }
}
/** A file another job published on one of this repository's branches; [] when it is not there, so homes only go without a name. */
async function published(path) {
  try {
    const res = await fetch(`https://raw.githubusercontent.com/lkc-studio/rate-data/${path}`, { signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) { console.warn(path, 'failed:', String(e)); return []; }
}
const from = `${now8().getUTCFullYear() - YEARS}-01-01`;
const newest = (a, b) => b.date.localeCompare(a.date);
const index = { asOf: today, from, to: '', cities: {} };
let nSale = 0, nPre = 0, nPark = 0;
for (const [code, name] of Object.entries(CITIES)) {
  const S = pooled(code, 'a').filter((x) => x.date >= from && x.dist), P = pooled(code, 'b').filter((x) => x.date >= from && x.dist);
  if (!S.length && !P.length) continue;
  const register = await published(`tw-homes/communities/${code}.json`);
  if (register.length) console.log('named', name, JSON.stringify(nameHomes(register, name, S, (await published(`tw-presale/${code}.json`)).projects ?? [])));
  const strip = (a, d) => a.replace(name, '').replace(d, '');
  /** district → [finished homes by year, pre-sales] */
  const dists = {};
  for (const [d, l] of group(S, (x) => x.dist)) {
    const years = {};
    for (const [y, v] of group(l, (x) => x.date.slice(0, 4))) {
      // [date, address, type, total 萬, 萬/坪, 坪, floor, floors, rooms, 廳, 衛, built year, 1 = with parking, community or '', 1 = sold within two years of completion]
      write(`sale/${y}/${code}/${d}.json`, v.sort(newest).map((x) => [x.date, strip(x.addr, d), x.type, r0(x.total), r1(x.unit), r1(x.ping), x.floor, x.floors, x.rooms || 0, x.halls || 0, x.baths || 0, x.built, x.park ? 1 : 0, x.com ?? '', x.age !== null && x.age < 2 ? 1 : 0]));
      years[y] = v.length;
    }
    dists[d] = [years, 0];
    nSale += l.length;
  }
  for (const [d, l] of group(P, (x) => x.dist)) {
    // [date, project or address, type, total 萬, 萬/坪, 坪, floor, rooms, 廳, 衛, 1 = with parking]
    write(`pre/${code}/${d}.json`, l.sort(newest).map((x) => [x.date, x.project || strip(x.addr, d), x.type, r0(x.total), r1(x.unit), r1(x.ping), x.floor, x.rooms || 0, x.halls || 0, x.baths || 0, x.park ? 1 : 0]));
    (dists[d] ??= [{}, 0])[1] = l.length;
    nPre += l.length;
    nPark += l.filter((x) => x.park).length;
  }
  for (const x of [...S, ...P]) if (x.date > index.to) index.to = x.date;
  index.cities[code] = dists;
}
if (nSale < 200_000 || nPre < 50_000) throw new Error(`only ${nSale} sales and ${nPre} pre-sales`);
write('index.json', index);
console.log('sales', nSale, 'pre-sales', nPre, 'with parking', nPark, 'to', index.to);
