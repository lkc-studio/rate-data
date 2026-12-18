#!/usr/bin/env node
/**
 * Builds data/tw_property.json from Taiwan's 實價登錄 (actual price registration) open data (Node 20+).
 *   node scripts/update-property.mjs            download from the Ministry of the Interior
 *   node scripts/update-property.mjs dir/ …     read already-unzipped CSVs from one or more dirs (for testing)
 *
 * One release only holds about ten days of newly registered deals, so this pools the current period with the
 * last few seasons' files (DownloadSeason), drops duplicates by each record's 編號, and summarises two windows
 * by deal date: the last 3 months (top-level fields, as before) and the last 12 months (`y1`).
 *
 * The ministry publishes the current period's records on the 1st, 11th and 21st of each month as one zip
 * of CSVs, one per city and kind: <letter>_lvr_land_a.csv (existing homes), _b.csv (pre-sale) and _c.csv (rentals).
 * For each city: count, median price per ping (萬元/坪), median total (萬元), each district, and the
 * newest residential sales; pre-sale projects (建案) with their medians and newest sales; and rents
 * (whole-flat rentals for the medians, every rental in the newest list). A run that fails leaves the previous file untouched.
 * history keeps one entry per new release so the app can draw a trend over time.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OUT = new URL('../data/tw_property.json', import.meta.url);
const ZIP = 'https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip';
const SEASON_ZIP = (season) => `https://plvr.land.moi.gov.tw/DownloadSeason?season=${season}&type=zip&fileName=lvr_landcsv.zip`;
const SEASONS = 5; // current season and the four before it: enough for 12 months of deal dates
// A season's file appears only after the season ends; until then its earlier releases (1st, 11th, 21st) fill the gap.
const HISTORY_ZIP = (yyyymmdd) => `https://plvr.land.moi.gov.tw/DownloadHistory?type=history&fileName=${yyyymmdd}`;
const PING = 0.3025; // 1 m² = 0.3025 坪
const RECENT = 40; // newest sales per city
const PER_DIST = 12; // and at least this many per district, so a district picked in the app has its own list
const HISTORY = 120;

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
/** 建築完成年月 such as "1050315", "990315" or "10503" → 2016 / 2010 / 2016. */
function builtYear(s) {
  const t = String(s ?? '').trim();
  if (!/^\d{4,7}$/.test(t)) return null;
  const roc = Number(t.length === 7 || t.length === 5 ? t.slice(0, 3) : t.slice(0, 2));
  const y = roc + 1911;
  return y >= 1900 && y <= 2100 ? y : null;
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

/** Residential sales with a building, a price per m², and no family/related-party remark. */
function readSales(dir, file) {
  const path = join(dir, file);
  if (!existsSync(path)) return [];
  const rows = parseCsv(readFileSync(path, 'utf8').replace(/^﻿/, ''));
  if (rows.length < 3) return [];
  const h = rows[0].map((s) => s.trim());
  const col = (name) => h.indexOf(name);
  const C = {
    dist: col('鄉鎮市區'), target: col('交易標的'), addr: col('土地位置建物門牌'), date: col('交易年月日'),
    type: col('建物型態'), use: col('主要用途'), area: col('建物移轉總面積平方公尺'), total: col('總價元'),
    unit: col('單價元平方公尺'), floor: col('移轉層次'), floors: col('總樓層數'), built: col('建築完成年月'),
    note: col('備註'), rooms: col('建物現況格局-房'), project: col('建案名稱'), cancel: col('解約情形'), id: col('編號'),
  };
  if (C.dist < 0 || C.unit < 0 || C.total < 0) throw new Error(`${file}: unexpected header ${h.slice(0, 8).join(',')}`);
  const out = [];
  // Row 1 is the English header.
  for (const r of rows.slice(2)) {
    if (r.length < h.length - 2) continue;
    const target = r[C.target] ?? '';
    const use = r[C.use] ?? '';
    const type = r[C.type] ?? '';
    const note = r[C.note] ?? '';
    if (!target.includes('建物')) continue;
    if (use && !use.includes('住')) continue;
    if (/車位|工廠|廠辦|倉庫|店面|辦公/.test(type)) continue;
    if (/親友|員工|特殊關係|共有人|二親等|瑕疵|凶宅|毛胚/.test(note)) continue;
    if (C.cancel >= 0 && String(r[C.cancel] ?? '').trim()) continue; // pre-sale contract cancelled
    const unitM2 = num(r[C.unit]);
    const total = num(r[C.total]);
    const area = num(r[C.area]);
    const date = rocDate(r[C.date]);
    if (!unitM2 || !total || !date) continue;
    const unit = unitM2 / PING / 10_000; // 萬元/坪
    if (unit < 1 || unit > 500) continue; // drop obvious data-entry errors
    out.push({
      date, dist: r[C.dist], addr: halfWidth(r[C.addr] ?? ''), type: type.replace(/\(.*?\)/g, ''),
      total: total / 10_000, unit, ping: area * PING, floor: r[C.floor] ?? '', floors: r[C.floors] ?? '',
      rooms: C.rooms >= 0 ? num(r[C.rooms]) : 0, built: builtYear(r[C.built]),
      project: C.project >= 0 ? halfWidth(String(r[C.project] ?? '').trim()) : '',
      id: C.id >= 0 ? String(r[C.id] ?? '').trim() : '',
    });
  }
  return out;
}

/** Residential rentals: monthly rent (元), area, rental form (整層住家, 獨立套房…). */
function readRents(dir, file) {
  const path = join(dir, file);
  if (!existsSync(path)) return [];
  const rows = parseCsv(readFileSync(path, 'utf8').replace(/^﻿/, ''));
  if (rows.length < 3) return [];
  const h = rows[0].map((s) => s.trim());
  const col = (...names) => names.map((n) => h.indexOf(n)).find((i) => i >= 0) ?? -1;
  const C = {
    dist: col('鄉鎮市區'), target: col('交易標的'), addr: col('土地位置建物門牌'), date: col('租賃年月日', '交易年月日'),
    type: col('建物型態'), use: col('主要用途'), area: col('建物總面積平方公尺', '建物移轉總面積平方公尺'), total: col('總額元', '總價元'),
    floor: col('租賃層次', '移轉層次'), floors: col('總樓層數'), rooms: col('建物現況格局-房'), form: col('出租型態'), note: col('備註'), id: col('編號'),
  };
  if (C.dist < 0 || C.total < 0 || C.date < 0) throw new Error(`${file}: unexpected header ${h.slice(0, 12).join(',')}`);
  const out = [];
  for (const r of rows.slice(2)) {
    if (r.length < h.length - 2) continue;
    const target = r[C.target] ?? '';
    const use = r[C.use] ?? '';
    const type = r[C.type] ?? '';
    if (target && !/建物|房屋/.test(target)) continue; // rentals say 租賃房屋
    if (use && !use.includes('住')) continue;
    if (/車位|工廠|廠辦|倉庫|店面|辦公/.test(type)) continue;
    if (/親友|員工|特殊關係|店面|辦公/.test(r[C.note] ?? '')) continue;
    const rent = num(r[C.total]);
    const date = rocDate(r[C.date]);
    const ping = num(r[C.area]) * PING;
    if (!rent || !date || rent < 1000 || rent > 2_000_000) continue;
    out.push({
      date, dist: r[C.dist], addr: halfWidth(r[C.addr] ?? ''), type: type.replace(/\(.*?\)/g, ''), rent, ping,
      floor: C.floor >= 0 ? r[C.floor] ?? '' : '', floors: C.floors >= 0 ? r[C.floors] ?? '' : '',
      rooms: C.rooms >= 0 ? num(r[C.rooms]) : 0, form: C.form >= 0 ? String(r[C.form] ?? '').trim() : '',
      id: C.id >= 0 ? String(r[C.id] ?? '').trim() : '',
    });
  }
  return out;
}

const newest = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
/** Newest first: the first `top` rows, plus at least `perDist` per district so a district picked in the app has its own list. */
function newestList(list, top, perDist) {
  const seen = new Map();
  return [...list].sort(newest).filter((s, i) => {
    const k = (seen.get(s.dist) ?? 0) + 1;
    seen.set(s.dist, k);
    return i < top || k <= perDist;
  });
}

/** Pre-sale: projects (建案) with the most sales this period, and the newest sales. */
function presaleOf(list, city) {
  const byProj = new Map();
  for (const s of list) if (s.project) (byProj.get(s.project) ?? byProj.set(s.project, []).get(s.project)).push(s);
  const projects = [...byProj]
    .map(([name, l]) => [name, l[0].dist, l.length, r1(median(l.map((x) => x.unit))), r0(median(l.map((x) => x.total))), l.map((x) => x.date).sort().at(-1)])
    .sort((a, b) => b[2] - a[2])
    .slice(0, 60);
  return { ...summarise(list), projects };
}

/** Rents: medians from whole-flat rentals (rooms in shared flats would skew per-ping figures). */
function rentOf(list, city) {
  const whole = list.filter((x) => !x.form || x.form.includes('整'));
  const perPing = (l) => r0(median(l.filter((x) => x.ping >= 3).map((x) => x.rent / x.ping)));
  const byDist = new Map();
  for (const s of whole) (byDist.get(s.dist) ?? byDist.set(s.dist, []).get(s.dist)).push(s);
  const districts = [...byDist].map(([name, l]) => ({ name, n: l.length, rent: r0(median(l.map((x) => x.rent))), perPing: perPing(l) })).sort((a, b) => b.n - a.n);
  return { n: whole.length, all: list.length, rent: r0(median(whole.map((x) => x.rent))), perPing: perPing(whole), districts };
}

function summarise(list) {
  return { n: list.length, unit: r1(median(list.map((x) => x.unit))), total: r0(median(list.map((x) => x.total))) };
}

/** Read every dir's files for one city and kind, keeping one copy of each record (by 編號). */
function pooled(dirs, file, read) {
  const out = [];
  const ids = new Set();
  for (const dir of dirs) {
    for (const x of read(dir, file)) {
      const k = x.id || `${x.date}|${x.addr}|${x.total ?? x.rent}|${x.floor}`;
      if (ids.has(k)) continue;
      ids.add(k);
      out.push(x);
    }
  }
  return out;
}

const daysAgo = (d) => new Date(Date.now() + 8 * 3600e3 - d * 86400e3).toISOString().slice(0, 10);

/** Medians for one window of deals. */
function windowStats(sales, presale, rents, name) {
  const byDist = new Map();
  for (const s of sales) (byDist.get(s.dist) ?? byDist.set(s.dist, []).get(s.dist)).push(s);
  const districts = [...byDist].map(([d, l]) => ({ name: d, ...summarise(l) })).sort((a, b) => b.n - a.n);
  return { ...summarise(sales), districts, presale: presaleOf(presale, name), rent: rentOf(rents, name) };
}

function build(dirs) {
  const cities = [];
  const from3 = daysAgo(92);
  const from12 = daysAgo(366);
  let files = 0;
  for (const [code, name] of Object.entries(CITIES)) {
    const sales = pooled(dirs, `${code}_lvr_land_a.csv`, readSales).filter((x) => x.date >= from12);
    const presale = pooled(dirs, `${code}_lvr_land_b.csv`, readSales).filter((x) => x.date >= from12);
    const rents = pooled(dirs, `${code}_lvr_land_c.csv`, readRents).filter((x) => x.date >= from12);
    files += sales.length + presale.length + rents.length;
    if (!sales.length && !presale.length) continue;
    const in3 = (x) => x.date >= from3;
    const m3 = windowStats(sales.filter(in3), presale.filter(in3), rents.filter(in3), name);
    const y1 = windowStats(sales, presale, rents, name);
    // Newest deals (from the last 12 months), at least a few per district.
    const recent = newestList(sales, RECENT, PER_DIST).map((s) => [s.date, s.dist, s.addr.replace(name, ''), s.type, r0(s.total), r1(s.unit), r1(s.ping), s.floor, s.floors, s.rooms || null, s.built]);
    const presaleRecent = newestList(presale, 30, 8).map((s) => [s.date, s.dist, s.project || s.addr.replace(name, ''), r0(s.total), r1(s.unit), r1(s.ping), s.floor, s.rooms || null]);
    const rentRecent = newestList(rents, 30, 8).map((s) => [s.date, s.dist, s.addr.replace(name, ''), s.form || s.type, r0(s.rent), r1(s.ping), s.floor, s.rooms || null]);
    cities.push({
      code, name,
      n: m3.n, unit: m3.unit, total: m3.total, districts: m3.districts,
      presale: { ...m3.presale, recent: presaleRecent },
      rent: { ...m3.rent, recent: rentRecent },
      recent,
      y1: { n: y1.n, unit: y1.unit, total: y1.total, districts: y1.districts, presale: y1.presale, rent: y1.rent },
    });
  }
  if (cities.length < 6) throw new Error(`only ${cities.length} cities parsed (${files} records)`);
  const dates = cities.flatMap((c) => c.recent.map((r) => r[0])).sort();
  return { cities, latest: dates.at(-1) ?? null, from3, from12 };
}

/** ROC season ids, newest first: 115S4, 115S3, … */
function seasons(n) {
  const now = new Date(Date.now() + 8 * 3600e3);
  let y = now.getUTCFullYear() - 1911;
  let q = Math.floor(now.getUTCMonth() / 3) + 1;
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}S${q}`);
    if (--q === 0) { q = 4; y--; }
  }
  return out;
}

function fetchZip(url, dir) {
  const zip = join(dir, 'lvr.zip');
  execFileSync('curl', ['-fsSL', '--retry', '3', '--max-time', '300', '-A', 'Mozilla/5.0 (rate-data updater)', '-o', zip, url], { stdio: 'inherit' });
  execFileSync('unzip', ['-q', '-o', zip, '-d', dir], { stdio: 'inherit' });
}

function main() {
  let dirs = process.argv.slice(2);
  if (!dirs.length) {
    const cur = mkdtempSync(join(tmpdir(), 'lvr-'));
    fetchZip(ZIP, cur); // the current period is required
    dirs = [cur];
    const missing = [];
    for (const season of seasons(SEASONS)) {
      const d = mkdtempSync(join(tmpdir(), `lvr-${season}-`));
      try {
        fetchZip(SEASON_ZIP(season), d);
        dirs.push(d);
        console.log('season', season, 'ok');
      } catch {
        console.log('season', season, 'not available');
        missing.push(season);
      }
    }
    // Past releases of the newest season(s) not yet published as a whole.
    for (const season of missing.slice(0, 1)) {
      const y = Number(season.slice(0, -2)) + 1911;
      const q = Number(season.slice(-1));
      const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
      for (let m = (q - 1) * 3 + 1; m <= q * 3; m++) {
        for (const day of ['01', '11', '21']) {
          const stamp = `${y}${String(m).padStart(2, '0')}${day}`;
          if (stamp >= today) continue;
          const d = mkdtempSync(join(tmpdir(), `lvr-${stamp}-`));
          try {
            fetchZip(HISTORY_ZIP(stamp), d);
            dirs.push(d);
            console.log('release', stamp, 'ok');
          } catch {
            console.log('release', stamp, 'not available');
          }
        }
      }
    }
  }
  const { cities, latest, from3, from12 } = build(dirs);
  let prev = null;
  try { prev = JSON.parse(readFileSync(OUT, 'utf8')); } catch {}
  // A new release is spotted by its contents changing; then each city's median is added to history.
  const sig = cities.map((c) => `${c.code}${c.n}:${c.unit}`).join('|');
  const history = prev?.history ?? {};
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  if (prev?.sig !== sig) {
    for (const c of cities) {
      const h = (history[c.code] ??= []);
      h.push([today, c.unit, c.n]);
      if (h.length > HISTORY) h.splice(0, h.length - HISTORY);
    }
  }
  const out = {
    asOf: prev?.sig === sig ? prev.asOf : today,
    latest,
    sig,
    source: '內政部不動產交易實價查詢服務網 開放資料（本期及近季）',
    windows: { m3: from3, y1: from12 },
    unit: '萬元/坪',
    recentColumns: ['date', 'district', 'address', 'type', 'total', 'unit', 'ping', 'floor', 'floors', 'rooms', 'built'],
    presaleColumns: { projects: ['project', 'district', 'n', 'unit', 'total', 'latest'], recent: ['date', 'district', 'project', 'total', 'unit', 'ping', 'floor', 'rooms'] },
    rentColumns: { recent: ['date', 'district', 'address', 'form', 'rent', 'ping', 'floor', 'rooms'] },
    cities,
    history,
  };
  writeFileSync(OUT, JSON.stringify(out));
  const tp = cities.find((c) => c.code === 'a');
  console.log('臺北 3m sales', tp?.n, tp?.unit, 'presale', tp?.presale.n, 'rent', tp?.rent.n, tp?.rent.rent, '| 1y sales', tp?.y1.n, tp?.y1.unit, 'presale', tp?.y1.presale.n, 'rent', tp?.y1.rent.n, '| recent', tp?.recent.length, tp?.presale.recent.length, tp?.rent.recent.length);
  console.log('tw_property', cities.length, 'cities, latest', latest, prev?.sig === sig ? '(unchanged)' : '(new release)');
}

main();
