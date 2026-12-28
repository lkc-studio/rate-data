/**
 * Community (社區) names for 實價登錄 records, which only carry street addresses.
 *
 * Names come from the cities' open registers of apartment-building management organisations (公寓大廈管理組織報備清冊,
 * 政府資料開放授權條款第 1 版). A record gets a name when
 *  1. its door number is listed in the register (singly, or inside a listed range), or
 *  2. it was completed on the same day, on the same road, with the same number of storeys as homes matched by 1,
 *     and those all belong to one community (a register often lists one door for a whole development).
 *  3. it was completed on the same day on the same road as homes matched above, whatever its storeys, those all belong to one
 *     community, and a pre-sale project of exactly that name was filed on that road (towers of one project often differ in height).
 * Anything else stays unnamed. 臺中市 and 屏東縣 publish names without addresses, and the other cities publish nothing.
 */
const CATALOG = 'https://data.gov.tw/datasets/export/csv';
/** city code → open-data id, and the columns that hold district (if any), name and address */
const SETS = {
  a: { id: 132391, dist: /^行政區$/, name: /管委會名稱/, addr: /設置地址|地址/ },
  f: { id: 139727, dist: /^town/, name: /^organization/, addr: /^address/ },
  h: { id: 30634, name: /管理委員會/, addr: /建築物地址/ },
  d: { id: 120168, name: /管理委員會/, addr: /建築物地址/ },
  o: { id: 87886, dist: /^行政區$/, name: /公寓大廈名稱/, addr: /建築地址/ },
  n: { id: 166926, dist: /^鄉鎮市$/, name: /管委會名稱/, addr: /座落地址/ },
  i: { id: 52419, name: /^名稱/, addr: /^地址/ },
  g: { id: 167015, name: /管委會名稱/, addr: /^地址/ },
};

const ZH = '〇一二三四五六七八九';
const toZh = (n) => (n < 10 ? ZH[n] : n < 20 ? `十${n % 10 ? ZH[n % 10] : ''}` : `${ZH[Math.floor(n / 10)]}十${n % 10 ? ZH[n % 10] : ''}`);
/** 二十三 → 23 (door and lane numbers only) */
const fromZh = (z) => {
  if (!/[十百]/.test(z)) return z.split('').map((c) => ZH.indexOf(c)).join('');
  const m = /^(?:(.)?百)?零?〇?(?:(.)?(十))?(.)?$/.exec(z);
  if (!m) return z;
  const d = (c) => (c ? ZH.indexOf(c) : 0);
  return String((z.includes('百') ? (d(m[1]) || 1) * 100 : 0) + (m[3] ? (d(m[2]) || 1) * 10 : 0) + d(m[4]));
};
const half = (s) => s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ');
/** One spelling for both sources: 臺, no spaces, 一段, 1號. */
export function clean(s) {
  return half(String(s ?? '')).replace(/\s+/g, '').replace(/台/g, '臺').replace(/[－–—―]/g, '-').replace(/[～〜∼]/g, '~')
    .replace(/(\d+)段/g, (_, n) => `${toZh(Number(n))}段`)
    .replace(/[〇一二三四五六七八九十百]+(?=號|巷|弄)/g, fromZh)
    // 5-3號 is door 5之3; 2-102號 can only be a range.
    .replace(/(\d+)-(\d+)號/g, (_, a, b) => (Number(b) - Number(a) >= 20 ? `${a}~${b}號` : `${a}之${b}號`));
}
/** Address without city, district, village and neighbourhood. */
export function street(s, city, dist) {
  let a = clean(s).replace(/^\d{3,6}(?=\D)/, '').replace(clean(city), '');
  if (dist) a = a.replace(clean(dist), '');
  a = a.replace(/^[^\d路街道]{1,3}里(?=\d|[^路街]*[路街道])/, '').replace(/^\d+鄰/, '').replace(/^[^\d路街道]{1,3}里\d+鄰/, '');
  return a;
}
/** "新市一路一段282巷16之3號5樓" → { base: 新市一路一段282巷, road: 新市一路一段, no: 16, sub: 3 } */
export function door(a) {
  const m = /^(.*?[路街道段巷弄衖村莊寮厝坑里])(\d+)(?:之(\d+))?號(?:之(\d+))?/.exec(a);
  if (!m) return null;
  return { base: m[1], road: m[1].replace(/\d+巷.*$/, '').replace(/\d+弄.*$/, ''), no: Number(m[2]), sub: Number(m[3] ?? m[4] ?? 0) };
}
/** Every door a register entry lists: single numbers, and ranges written with ~, 至 or a clearly range-like dash. */
export function doors(a) {
  const m = /^(.*?[路街道段巷弄衖村莊寮厝坑里])(?=\d+(?:之\d+)?(?:號|[~至、,.及-]))(.*)$/.exec(a);
  if (!m) return [];
  const base = m[1];
  const out = [];
  // Stop at a floor, a bracket or the next street name.
  const tail = m[2].replace(/號[^號、,]*?樓(?:之?\d+號?)?/g, '號').replace(/號之(\d+)/g, '之$1號').split(/[(（]|\d+(?:樓|F|巷|弄)|[^\d之號~至、,.及和與;；-]/)[0];
  const re = /(\d+)(?:之(\d+))?號?(?:(~|至|-)(\d+)(?:[之-](\d+))?號?|之(\d+)~(\d+))?/g;
  for (let k = re.exec(tail); k; k = re.exec(tail)) {
    const from = Number(k[1]), to = k[4] ? Number(k[4]) : 0;
    if (to > from && to - from <= 600) out.push({ base, from, to });
    else out.push({ base, from, to: from, sub: Number(k[2] ?? 0) });
  }
  return out;
}
/** 台北灣第一期社區管理委員會 → 台北灣第一期 */
export function title(s) {
  const raw = half(String(s ?? ''));
  // A small building may register one person as its manager: never carry people's names.
  if (/負責人/.test(raw) && !/社區|大樓|大廈|華廈|公寓/.test(raw.replace(/公寓大[廈厦夏]管理/, ''))) return '';
  const n = raw.trim().replace(/\s+/g, ' ').replace(/[%?*\uFFFD\uE000-\uF8FF]+/g, '')
    .replace(/(?:公寓大[廈厦夏樓])?(?:住戶)?(?:管理委員會|管理委員|管理負責人|管理組織|管委會|管理會).*$/, '').replace(/(.{2,})公寓大[廈厦夏]?$/, '$1').replace(/(.{2,})社區$/, '$1').trim();
  // Three characters starting with a surname read as a person unless they end like a building name.
  if (/^[王李張劉陳楊黃趙吳周徐孫馬朱胡林郭何高羅鄭梁謝許蔡曾洪邱廖賴葉蘇莊江詹簡呂彭游潘盧沈余魏范鍾鐘方柯石姚宋溫杜唐傅邵薛尤涂施顏翁戴田董康丁姜嚴連卓童程曹鄧蕭侯袁白巫紀歐夏金倪阮包嵇湯汪].{2}$/.test(n) && !/[閣館舘園居墅屋城璽綻翠春池會匯滙棧賦湛岸堂廈樓苑邸第家莊湖灣山海]$/.test(n)) return '';
  if (n.length < 2 || n.length > 24 || /先生|小姐|女士|^[\d\s\p{P}]+$|號$|\d樓$/u.test(n)) return '';
  return n;
}

/** Some registers note the chairperson's (主委) home beside the building's address. That is about a person: drop the note, and the floor of an address so marked. */
export function place(s) {
  const a = clean(s);
  if (!/主委|主任委員/.test(a)) return a;
  const b = a.split(/[(（]|主委|主任委員/)[0];
  return /^.*號(?:之\d+)?/.exec(b)?.[0] ?? b;
}

const decode = (buf) => {
  const u = new TextDecoder('utf-8').decode(buf);
  const bad = (u.match(/\uFFFD/g) ?? []).length;
  return bad > u.length / 200 ? new TextDecoder('big5').decode(buf) : u;
};
async function get(url, ms = 120_000) {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (rate-data updater)' }, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return decode(Buffer.from(await res.arrayBuffer()));
}

/** city code → [[district or '', name, address]]; a city whose file cannot be read keeps its previous list. */
export async function loadRegisters(parseCsv, cities, prev) {
  let catalog = null;
  try {
    const rows = parseCsv((await get(CATALOG, 240_000)).replace(/^\uFEFF/, ''));
    const col = (n) => rows[0].findIndex((x) => x.trim() === n);
    const [id, fmt, url, lic] = ['資料集識別碼', '檔案格式', '資料下載網址', '授權方式'].map(col);
    catalog = new Map(rows.slice(1).map((r) => [Number(r[id]), { fmt: r[fmt]?.split(';') ?? [], url: r[url]?.split(';') ?? [], lic: r[lic] ?? '' }]));
  } catch (e) { console.warn('communities: catalogue failed', String(e), String(e.cause ?? '')); }
  const out = {};
  for (const [code, s] of Object.entries(SETS)) {
    try {
      const d = catalog?.get(s.id);
      if (!d) throw new Error('not in the catalogue');
      if (!d.lic.includes('政府資料開放授權條款')) throw new Error(`licence changed: ${d.lic}`);
      const list = [];
      let sizes = [];
      for (const u of d.url.filter((_, i) => d.fmt[i] === 'CSV')) {
        const rows = parseCsv((await get(u)).replace(/^\uFEFF/, ''));
        const h = rows[0].map((x) => half(x).trim());
        const at = (re) => (re ? h.findIndex((x) => re.test(x)) : -1);
        const D = at(s.dist), N = at(s.name), A = at(s.addr);
        if (N < 0 || A < 0) throw new Error(`columns ${h.join(',')}`);
        sizes.push(rows.length);
        for (const r of rows.slice(1)) if (r[N]?.trim() && r[A]?.trim()) list.push([(D >= 0 ? r[D] ?? '' : '').trim(), title(r[N]), place(r[A]).slice(0, 80)]);
      }
      const uniq = [...new Map(list.filter((x) => x[1]).map((x) => [x.join('|'), x])).values()];
      if (uniq.length < 50) throw new Error(`only ${uniq.length} entries`);
      out[code] = uniq;
      console.log('communities', cities[code], uniq.length, 'files', sizes.join(','));
    } catch (e) {
      const old = prev(code);
      console.warn('communities', cities[code], 'failed:', String(e).slice(0, 200), String(e.cause?.code ?? e.cause ?? ''), old ? 'kept previous' : 'none');
      if (old) out[code] = old.map(([d, n, a]) => [d, n, place(a)]);
    }
  }
  return out;
}

/**
 * Sets x.com on every sale and rental of one city. `projects`: rows of tw-presale's <code>.json. `others`: records that are not homes
 * (parking spaces); they are named from the register and from the homes at the same door or in the same building, and never change a home's name. Returns how many were named by door, by building and by project.
 */
export function nameHomes(register, city, homes, projects = [], others = []) {
  const dists = [...new Set([...homes, ...others].map((x) => x.dist))].filter(Boolean).sort((a, b) => b.length - a.length);
  const single = new Map(), ranges = new Map();
  for (const [d, name, addr] of register) {
    const dist = dists.find((x) => clean(addr).includes(clean(x))) ?? dists.find((x) => d && x.startsWith(d)) ?? (dists.length === 1 || !/區|鄉|鎮/.test(addr) ? '' : null);
    if (dist === null) continue;
    for (const k of doors(street(addr, city, dist))) {
      const b = `${dist}|${k.base}`;
      if (k.to > k.from) { if (!ranges.has(b)) ranges.set(b, []); ranges.get(b).push({ ...k, name }); }
      else {
        // Later entries are later filings, so a building that changed its name keeps the current one.
        single.set(`${b}|${k.from}|${k.sub}`, name);
        if (k.sub && !single.has(`${b}|${k.from}|0`)) single.set(`${b}|${k.from}|0`, name);
      }
    }
  }
  /** The register's name for a door, looked up in its district first, then among entries that give no district. */
  const listed = (dist, k) => {
    for (const d of [dist, '']) {
      const b = `${d}|${k.base}`;
      const hit = single.get(`${b}|${k.no}|${k.sub}`) ?? single.get(`${b}|${k.no}|0`)
        ?? (() => {
          const r = (ranges.get(b) ?? []).filter((r) => k.no >= r.from && k.no <= r.to && ((r.to - r.from) % 2 === 1 || (k.no - r.from) % 2 === 0));
          return new Set(r.map((y) => y.name)).size === 1 ? r[0].name : undefined;
        })();
      if (hit) return hit;
    }
  };
  let byDoor = 0, byBuilding = 0;
  const groups = new Map(), doorsSeen = new Map();
  for (const x of homes) {
    const k = door(street(x.addr, city, x.dist));
    if (!k) continue;
    x.k = k;
    const hit = listed(x.dist, k);
    if (hit) { x.com = hit; byDoor++; }
    if (x.day) {
      x.g = `${x.dist}|${k.road}|${x.day}|${x.floors}`;
      if (x.com) { if (!groups.has(x.g)) groups.set(x.g, new Set()); groups.get(x.g).add(x.com); }
    }
  }
  for (const x of homes) if (!x.com && x.g && groups.get(x.g)?.size === 1) { x.com = [...groups.get(x.g)][0]; byBuilding++; }
  // Rule 3. Names must agree in full: 第一期 and 第二期 on one road are different communities.
  let byProject = 0;
  const filed = new Set(projects.map(([name, dist, road]) => `${dist}|${clean(road)}|${clean(name)}`));
  const days = new Map();
  const dayOf = (x) => `${x.dist}|${x.k.road}|${x.day}`;
  for (const x of homes) if (x.com && x.g) {
    if (!days.has(dayOf(x))) days.set(dayOf(x), new Set());
    days.get(dayOf(x)).add(x.com);
  }
  for (const x of homes) if (!x.com && x.g) {
    const s = days.get(dayOf(x));
    const name = s?.size === 1 ? [...s][0] : '';
    if (name && filed.has(`${x.dist}|${x.k.road}|${clean(name)}`)) { x.com = name; byProject++; }
  }
  // A door named in one record names the same door in records without a completion date.
  for (const x of homes) if (x.com && x.k) {
    const id = `${x.dist}|${x.k.base}|${x.k.no}|${x.k.sub}`;
    if (!doorsSeen.has(id)) doorsSeen.set(id, new Set());
    doorsSeen.get(id).add(x.com);
  }
  for (const x of homes) if (!x.com && x.k) {
    const s = doorsSeen.get(`${x.dist}|${x.k.base}|${x.k.no}|${x.k.sub}`);
    if (s?.size === 1) { x.com = [...s][0]; byBuilding++; }
  }
  let named = 0;
  const only = (s) => (s?.size === 1 ? [...s][0] : undefined);
  for (const x of others) {
    const k = door(street(x.addr, city, x.dist));
    if (!k) continue;
    x.com = listed(x.dist, k) ?? only(doorsSeen.get(`${x.dist}|${k.base}|${k.no}|${k.sub}`)) ?? (x.day ? only(groups.get(`${x.dist}|${k.road}|${x.day}|${x.floors}`)) : undefined);
    if (x.com) named++;
  }
  return { homes: homes.length, byDoor, byBuilding, byProject, others: others.length, othersNamed: named };
}
