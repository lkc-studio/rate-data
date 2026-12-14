const urls = {
  us: ['https://feeds.content.dowjones.io/public/rss/mw_topstories', 'https://www.cnbc.com/id/100003114/device/rss/rss.html', 'https://www.cnbc.com/id/15839069/device/rss/rss.html', 'https://finance.yahoo.com/news/rssindex', 'https://www.nasdaq.com/feed/rssoutbound?category=Stocks'],
  tw: ['https://tw.stock.yahoo.com/rss?category=tw-market', 'https://news.cnyes.com/api/v3/news/category/tw_stock?limit=5', 'https://feeds.feedburner.com/rsscna/finance', 'https://www.cna.com.tw/rss/aie.xml'],
  hk: ['https://rthk.hk/rthk/news/rss/c_expressnews_cfinance.xml', 'https://hk.finance.yahoo.com/news/rss', 'https://news.cnyes.com/api/v3/news/category/hk_stock?limit=5', 'https://www.hk01.com/rss/channel/396'],
};
for (const [k, list] of Object.entries(urls)) for (const u of list) {
  try {
    const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; rate-data/1.0)', accept: '*/*' } });
    const t = await r.text();
    const items = (t.match(/<item[\s>]/g) || []).length;
    const title = (t.match(/<item[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/) || [])[1];
    const date = (t.match(/<pubDate>([^<]+)/) || [])[1];
    console.log(`== ${k} ${u} ${r.status} ${r.headers.get('content-type')} items=${items} | ${title?.slice(0, 80)} | ${date}${items ? '' : ' | ' + t.slice(0, 200).replace(/\s+/g, ' ')}`);
  } catch (e) { console.log(`== ${k} ${u} ERR ${e}`); }
}
