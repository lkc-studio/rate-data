const d = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
for (const u of [
  `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${d}&type=ALLBUT0999&response=json`,
  `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=json`,
  `https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQ?date=${d.slice(0,4)}/${d.slice(4,6)}/${d.slice(6)}&response=json`,
  'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL',
]) {
  try {
    const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { console.log('==', u, r.status, t.slice(0, 120)); continue; }
    if (Array.isArray(j)) { console.log('==', u, r.status, 'rows', j.length, JSON.stringify(j[0])); continue; }
    const tables = j.tables ? j.tables.map((x) => `${x.title}|${(x.fields||[]).join(',')}|rows=${(x.data||[]).length}|${JSON.stringify((x.data||[])[0])}`) : [];
    console.log('==', u, r.status, 'stat', j.stat, 'date', j.date, 'keys', Object.keys(j).join(','), '\n', tables.join('\n ').slice(0, 2500), (j.fields || []).join(','), JSON.stringify((j.data || j.aaData || [])[0] ?? '').slice(0, 300));
  } catch (e) { console.log('==', u, 'ERR', String(e)); }
}
