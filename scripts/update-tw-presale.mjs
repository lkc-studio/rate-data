#!/usr/bin/env node
/**
 * Pre-sale housing projects filed with the ministry (本期預售屋建案備查資料, data.gov.tw 176351, 政府資料開放授權條款第 1 版), for the
 * free Taiwan housing app (hktw-free). Node 20+:  node scripts/update-tw-presale.mjs OUTDIR
 *
 * Sellers must file each project before selling it (since 2021-07-01); the ministry rebuilds the file on the 1st of each month.
 * OUTDIR gets <city code>.json, one per city, and index.json with the release date and the filing dates covered. Text is kept as
 * filed: nothing is worked out or guessed. ROC dates in it are only spaced out (1100701 → 110/07/01).
 * Names of private people are left out: a builder is kept only when it is a company or an organisation, without its 負責人.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OUT = process.argv[2];
if (!OUT) throw new Error('usage: update-tw-presale.mjs OUTDIR');
const FILE = 'https://plvr.land.moi.gov.tw/opendata/lvr_buildcasecsv.zip';
const CITIES = {
  a: '臺北市', f: '新北市', h: '桃園市', b: '臺中市', d: '臺南市', e: '高雄市',
  c: '基隆市', o: '新竹市', j: '新竹縣', k: '苗栗縣', n: '彰化縣', m: '南投縣', p: '雲林縣',
  i: '嘉義市', q: '嘉義縣', t: '屏東縣', g: '宜蘭縣', u: '花蓮縣', v: '臺東縣', x: '澎湖縣', w: '金門縣', z: '連江縣',
};

/** Split CSV text into rows, honouring quoted fields (which may hold commas or newlines). */
function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', q = false;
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
const tidy = (s) => String(s ?? '').replace(/[０-９Ａ-Ｚａ-ｚ－（）：；，]/g, (c) => ({ '（': '(', '）': ')', '：': ':', '；': ';', '，': ',' })[c] ?? String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s+/g, ' ').trim();
/** "1151203" (ROC year 115) → "2026-12-03"; anything malformed → ''. */
const rocDate = (s) => {
  const m = /^(\d{2,3})(\d{2})(\d{2})$/.exec(String(s ?? '').trim());
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= 31 ? `${Number(m[1]) + 1911}-${m[2]}-${m[3]}` : '';
};
const ORG = /(股份有限公司|有限公司|公司|銀行|商行|企業社|工程行|建設社|合作社|基金會|協會|公會|農會|政府|管理處|管理局|中心|都市更新會|更新會)/;
/** Companies and organisations only. '' when the builder is one or more private people. */
function builder(s) {
  const kept = [];
  let people = false;
  for (const part of tidy(s).split(/[、,;\/]|\s+/)) {
    const m = ORG.exec(part);
    if (!m) { if (part && !/^\(?(負責人|代表人|董事長|法定代理人)/.test(part)) people = true; continue; }
    const name = part.slice(0, m.index + m[0].length).replace(/^.*(?:負責人|代表人|董事長|法定代理人)[:]?[^公司]{0,6}?(?=\S+公司)/, '').replace(/^[()\d.:]+/, '');
    if (name.length > 3 && !kept.includes(name)) kept.push(name);
  }
  return kept.length ? kept.slice(0, 4).join('、') + (kept.length > 4 || people ? ' 等' : '') : '';
}
/** The seller's own words, without phone numbers or named people. */
const selling = (s) => tidy(s).replace(/(?<!\d)(1[0-2]\d)([01]\d)([0-3]\d)(?!\d)/g, '$1/$2/$3').replace(/\(?0\d{1,2}\)?[-\s]?\d{3,4}[-\s]?\d{3,4}(#\d+)?/g, '').replace(/(聯絡人|負責人|代表人)[:]?[\u4e00-\u9fff]{2,4}/g, '').replace(/;+$/, '');

const dir = mkdtempSync(join(tmpdir(), 'presale-'));
const zip = join(dir, 'x.zip');
execFileSync('curl', ['-sSfL', '--retry', '3', '-m', '180', '-A', 'Mozilla/5.0 (rate-data updater)', '-o', zip, FILE], { stdio: 'inherit' });
execFileSync('unzip', ['-qo', zip, '-d', dir], { stdio: 'inherit' });
mkdirSync(OUT, { recursive: true });

const index = { asOf: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), release: '', from: '', to: '', cities: {} };
let total = 0, odd = 0, noOrg = 0;
for (const [code, city] of Object.entries(CITIES)) {
  const path = join(dir, `${code}_lvr_buildcase.csv`);
  if (!existsSync(path)) continue;
  const made = statSync(path).mtime.toISOString().slice(0, 10);
  if (made > index.release) index.release = made;
  const rows = parseCsv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  const h = rows[0].map((x) => x.trim());
  const at = (r, k) => { const i = h.indexOf(k); if (i < 0) throw new Error(`${code}: no column ${k}`); return r[i] ?? ''; };
  const seen = new Map();
  for (const r of rows.slice(2)) {
    const name = tidy(at(r, '建案名稱')), dist = tidy(at(r, '鄉鎮市區'));
    if (!name || !dist) continue;
    const filed = rocDate(at(r, '申報備查日期'));
    const b = builder(at(r, '起造人'));
    // [project, district, street, builder ('' = private), units as filed, zoning, use, structure, filed, selling period as filed, land, permit date, permit no., first registration date or '']
    const row = [name, dist, tidy(at(r, '坐落街道')), b, tidy(at(r, '層棟戶數')), tidy(at(r, '使用分區')), tidy(at(r, '主要用途')), tidy(at(r, '主要建材')), filed, selling(at(r, '銷售期間')), tidy(at(r, '坐落基地')), rocDate(at(r, '建照核發日期')), tidy(at(r, '建造執照')), rocDate(at(r, '第1次登記日期'))];
    const key = `${dist}|${name}|${row[12]}`;
    const old = seen.get(key);
    if (!old || filed >= old[8]) seen.set(key, row); // a project filed again under the same permit: the newest filing
    if (/[?\uFFFD]/.test(name)) odd++;
    if (!b) noOrg++;
    if (filed) {
      if (!index.from || filed < index.from) index.from = filed;
      if (filed > index.to) index.to = filed;
    }
  }
  const list = [...seen.values()].sort((a, b) => b[8].localeCompare(a[8]));
  writeFileSync(join(OUT, `${code}.json`), JSON.stringify({ code, city, projects: list }));
  index.cities[code] = [list.length, list.filter((x) => !x[13]).length];
  total += list.length;
}
if (total < 1000 || !index.release) throw new Error(`only ${total} projects`);
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index));
console.log(JSON.stringify(index));
console.log('projects', total, 'names with unreadable characters', odd, 'private builders', noOrg);
