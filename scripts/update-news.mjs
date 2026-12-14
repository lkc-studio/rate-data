// Market headlines for the app: title, link, source and time only (no article text), from the
// publishers' own public RSS feeds. Writes data/news.json. Run hourly by .github/workflows/update-news.yml.
import { readFile, writeFile } from 'node:fs/promises';

const FEEDS = {
  US: [
    ['CNBC', 'https://www.cnbc.com/id/100003114/device/rss/rss.html'],
    ['CNBC', 'https://www.cnbc.com/id/15839069/device/rss/rss.html'],
    ['MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_topstories'],
    ['Nasdaq', 'https://www.nasdaq.com/feed/rssoutbound?category=Stocks'],
  ],
  TW: [
    ['Yahoo奇摩股市', 'https://tw.stock.yahoo.com/rss?category=tw-market'],
    ['中央社', 'https://feeds.feedburner.com/rsscna/finance'],
  ],
  HK: [['香港電台', 'https://rthk.hk/rthk/news/rss/c_expressnews_cfinance.xml']],
  // Property news via Google News search feeds; '*' takes each item's own publisher.
  HKRE: [['*', `https://news.google.com/rss/search?q=${encodeURIComponent('樓市 OR 新盤 OR 二手樓 OR 樓價 OR 按揭 when:7d')}&hl=zh-HK&gl=HK&ceid=HK:zh-Hant`]],
  TWRE: [['*', `https://news.google.com/rss/search?q=${encodeURIComponent('房市 OR 房貸 OR 預售屋 OR 建商 OR 打房 when:7d -國旅 -觀光')}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`]],
};
const PER_MARKET = 40;
const OUT = new URL('../data/news.json', import.meta.url);

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]) : '';
};

async function feed(source, url) {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; rate-data news reader)', accept: 'application/rss+xml, application/xml, text/xml' } });
  if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
  const xml = await res.text();
  const out = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const b = m[0];
    let title = tag(b, 'title');
    const pub = source === '*' ? tag(b, 'source') : source;
    // Google News puts " - Publisher" at the end of each title.
    if (source === '*' && pub && title.endsWith(` - ${pub}`)) title = title.slice(0, -(pub.length + 3));
    let link = tag(b, 'link') || tag(b, 'guid');
    const when = Date.parse(tag(b, 'pubDate') || tag(b, 'dc:date'));
    if (!title || !/^https?:\/\//.test(link)) continue;
    if (source === '*' && /國旅|觀光|旅宿|飯店|酒店房價/.test(title)) continue; // hotel 'room prices', not property
    link = link.replace(/^http:/, 'https:');
    out.push({ t: title, u: link, s: pub || 'Google News', at: Number.isFinite(when) ? new Date(when).toISOString() : null });
  }
  return out;
}

let old = {};
let oldProp = {};
try {
  const prev = JSON.parse(await readFile(OUT, 'utf8'));
  old = prev.markets ?? {};
  oldProp = prev.property ?? {};
} catch {}
const markets = {};
for (const [m, list] of Object.entries(FEEDS)) {
  const items = [];
  for (const [source, url] of list) {
    try {
      items.push(...(await feed(source, url)));
    } catch (e) {
      console.warn(String(e));
    }
  }
  // Newest first, one entry per link and per title.
  const seen = new Set();
  const uniq = items
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .filter((x) => {
      const k1 = x.u, k2 = x.t.toLowerCase();
      if (seen.has(k1) || seen.has(k2)) return false;
      seen.add(k1);
      seen.add(k2);
      return true;
    })
    .slice(0, PER_MARKET);
  markets[m] = uniq.length ? uniq : (old[m] ?? []);
  console.log(m, markets[m].length, markets[m][0]?.t);
}

// ---- Property price indices for the ticker ----
const property = { ...oldProp };

// Rating and Valuation Department: private domestic price index, all classes, monthly (official, open data).
try {
  const res = await fetch('https://www.rvd.gov.hk/datagovhk/1.4M.csv', { headers: { 'user-agent': 'Mozilla/5.0 (compatible; rate-data)' } });
  if (!res.ok) throw new Error(`RVD HTTP ${res.status}`);
  const rows = (await res.text())
    .split(/\r?\n/)
    .map((l) => l.split(','))
    .filter((c) => /^\d{2}-\d{4}$/.test(c[0]?.trim()) && Number.isFinite(parseFloat(c[15])));
  const [last, prev] = [rows.at(-1), rows.at(-2)];
  if (!last || !prev) throw new Error('RVD: no rows');
  const [mm, yyyy] = last[0].trim().split('-');
  property.rvd = { v: parseFloat(last[15]), prev: parseFloat(prev[15]), month: `${yyyy}-${mm}`, provisional: (last[16] ?? '').trim() === 'P' };
  console.log('RVD', property.rvd);
} catch (e) {
  console.warn(String(e));
}

// Centaline City Leading Index (CCL), weekly: read from news headlines that report it.
try {
  const q = encodeURIComponent('CCL 中原城市領先指數 when:14d');
  const items = await feed('*', `https://news.google.com/rss/search?q=${q}&hl=zh-HK&gl=HK&ceid=HK:zh-Hant`);
  const pick = items
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .map((x) => {
      const v =
        x.t.match(/CCL[^0-9A-Za-z]{0,12}(?:最新)?(?:報|报)?\s*(\d{3}\.\d{1,2})\s*(?:點|点)/) ??
        x.t.match(/CCL.{0,30}?(?:報|报)\s*(\d{3}\.\d{1,2})\s*(?:點|点)/);
      const c = x.t.match(/(?:按周|按週)\s*(微升|微跌|升|跌)\s*(\d+(?:\.\d+)?)\s*%/);
      return v ? { v: parseFloat(v[1]), chg: c ? (c[1].includes('跌') ? -1 : 1) * parseFloat(c[2]) : null, at: x.at, s: x.s } : null;
    })
    .find(Boolean);
  if (pick) {
    const was = oldProp.ccl;
    // The weekly change, when the headline does not give it: compare with last week's stored figure.
    const prev = was && was.v !== pick.v ? was.v : was?.prev ?? null;
    property.ccl = { ...pick, prev, chg: pick.chg ?? (prev ? Math.round(((pick.v - prev) / prev) * 10000) / 100 : null) };
  }
  console.log('CCL', pick ?? 'not found, keeping', property.ccl);
} catch (e) {
  console.warn(String(e));
}

await writeFile(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), note: 'Headlines and links only; each story belongs to its publisher.', markets, property }));
