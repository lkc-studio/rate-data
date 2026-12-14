const d = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const [y, m, dd] = d.split('-');
const roc = `${Number(y) - 1911}/${m}/${dd}`;
for (const u of [
  `https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=${y}/${m}/${dd}&type=EW&response=json`,
  `https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${y}/${m}/${dd}&type=EW&response=json`,
  `https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php?l=zh-tw&d=${roc}&se=EW&o=json`,
  'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes',
]) {
  try {
    const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { console.log('==', u, r.status, t.slice(0, 100)); continue; }
    if (Array.isArray(j)) { console.log('==', u, r.status, 'rows', j.length, JSON.stringify(j[0]).slice(0, 400)); continue; }
    const tb = (j.tables || []).map((x) => `${x.title}|${(x.fields || []).join(',')}|rows=${(x.data || []).length}|${JSON.stringify((x.data || [])[0])}`);
    console.log('==', u, r.status, 'keys', Object.keys(j).join(','), 'date', j.date ?? j.reportDate, '\n', tb.join('\n ').slice(0, 1500), JSON.stringify(j.aaData?.[0] ?? '').slice(0, 300), j.iTotalRecords);
  } catch (e) { console.log('==', u, 'ERR', String(e)); }
}
