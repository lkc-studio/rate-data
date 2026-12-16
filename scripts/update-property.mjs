#!/usr/bin/env node
/**
 * Builds data/tw_property.json from Taiwan's 實價登錄 (actual price registration) open data (Node 20+).
 *   node scripts/update-property.mjs            download the current period from the Ministry of the Interior
 *   node scripts/update-property.mjs dir/       read already-unzipped CSVs from dir/ (for testing)
 *
 * The ministry publishes the current period's records on the 1st, 11th and 21st of each month as one zip
 * of CSVs, one per city and kind: <letter>_lvr_land_a.csv (existing homes) and _b.csv (pre-sale).
 * For each city: count, median price per ping (萬元/坪), median total (萬元), each district, and the
 * newest residential sales. A run that fails leaves the previous file untouched.
 * history keeps one entry per new release so the app can draw a trend over time.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OUT = new URL('../data/tw_property.json', import.meta.url);
const ZIP = 'https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip';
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
    note: col('備註'), rooms: col('建物現況格局-房'),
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
    });
  }
  return out;
}

function summarise(list) {
  return { n: list.length, unit: r1(median(list.map((x) => x.unit))), total: r0(median(list.map((x) => x.total))) };
}

function build(dir) {
  const files = readdirSync(dir);
  const cities = [];
  for (const [code, name] of Object.entries(CITIES)) {
    const sales = readSales(dir, `${code}_lvr_land_a.csv`);
    const presale = readSales(dir, `${code}_lvr_land_b.csv`);
    if (!sales.length && !presale.length) continue;
    const byDist = new Map();
    for (const s of sales) (byDist.get(s.dist) ?? byDist.set(s.dist, []).get(s.dist)).push(s);
    const districts = [...byDist]
      .map(([d, l]) => ({ name: d, ...summarise(l) }))
      .filter((d) => d.n >= 1)
      .sort((a, b) => b.n - a.n);
    const seen = new Map();
    const recent = [...sales]
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .filter((s, i) => {
        const k = (seen.get(s.dist) ?? 0) + 1;
        seen.set(s.dist, k);
        return i < RECENT || k <= PER_DIST;
      })
      .map((s) => [s.date, s.dist, s.addr.replace(name, ''), s.type, r0(s.total), r1(s.unit), r1(s.ping), s.floor, s.floors, s.rooms || null, s.built]);
    cities.push({ code, name, ...summarise(sales), presale: summarise(presale), districts, recent });
  }
  if (cities.length < 6) throw new Error(`only ${cities.length} cities parsed from ${files.length} files`);
  const dates = cities.flatMap((c) => c.recent.map((r) => r[0])).sort();
  return { cities, latest: dates.at(-1) ?? null };
}

function main() {
  let dir = process.argv[2];
  if (!dir) {
    dir = mkdtempSync(join(tmpdir(), 'lvr-'));
    const zip = join(dir, 'lvr.zip');
    execFileSync('curl', ['-fsSL', '--retry', '3', '--max-time', '300', '-A', 'Mozilla/5.0 (rate-data updater)', '-o', zip, ZIP], { stdio: 'inherit' });
    execFileSync('unzip', ['-q', '-o', zip, '-d', dir], { stdio: 'inherit' });
  }
  const { cities, latest } = build(dir);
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
    source: '內政部不動產交易實價查詢服務網 開放資料（本期）',
    unit: '萬元/坪',
    recentColumns: ['date', 'district', 'address', 'type', 'total', 'unit', 'ping', 'floor', 'floors', 'rooms', 'built'],
    cities,
    history,
  };
  writeFileSync(OUT, JSON.stringify(out));
  console.log('tw_property', cities.length, 'cities, latest', latest, prev?.sig === sig ? '(unchanged)' : '(new release)');
}

main();
