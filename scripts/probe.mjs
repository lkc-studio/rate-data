for (const s of ['xauusd', 'xagusd', 'dx.f', 'dxy']) {
  for (const u of [`https://stooq.com/q/d/l/?s=${s}&i=d`]) {
    try {
      const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' } });
      const t = await r.text();
      const lines = t.trim().split('\n');
      console.log(`== ${u} ${r.status} lines=${lines.length}\n${lines.slice(0, 2).join(' | ')} ... ${lines.slice(-2).join(' | ')}`);
    } catch (e) { console.log(`== ${u} ERR ${e}`); }
  }
}
const key = process.env.FRED_API_KEY;
for (const id of ['DTWEXBGS', 'DTWEXAFEGS']) {
  const r = await fetch(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&file_type=json&sort_order=desc&limit=3&api_key=${key}`);
  const j = await r.json(); console.log('==', id, r.status, JSON.stringify(j.observations?.slice(0, 3)));
}
for (const u of ['https://api.gold-api.com/history?symbol=XAU', 'https://api.gold-api.com/price/XAU']) {
  const r = await fetch(u); console.log('==', u, r.status, (await r.text()).slice(0, 200));
}
