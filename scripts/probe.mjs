// Temporary: prints the shape of candidate open-data endpoints so the real script can use the right fields.
const today = new Date(Date.now() + 8 * 3600e3);
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
const days = [...Array(6)].map((_, i) => ymd(new Date(today - i * 86400e3)));
const urls = [
  'https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL',
  'https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN',
  'https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL',
  'https://openapi.twse.com.tw/v1/exchangeReport/TWT48U',
  'https://openapi.twse.com.tw/v1/fund/T86',
  'https://openapi.twse.com.tw/v1/fund/TWT38U',
  'https://openapi.twse.com.tw/v1/fund/BFI82U',
  ...days.slice(0, 4).map((d) => `https://www.twse.com.tw/rwd/zh/fund/T86?date=${d}&selectType=ALLBUT0999&response=json`),
  ...days.slice(0, 2).map((d) => `https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=${d}&selectType=STOCK&response=json`),
  'https://www.twse.com.tw/rwd/zh/exRight/TWT48U?response=json',
  'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis',
  'https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading',
  'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_margin_balance',
  'https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost',
  'https://api.stlouisfed.org/fred/series/observations?series_id=DEXTAUS&file_type=json&sort_order=desc&limit=2&api_key=' + process.env.FRED_API_KEY,
  'https://api.stlouisfed.org/fred/series/observations?series_id=DEXHKUS&file_type=json&sort_order=desc&limit=2&api_key=' + process.env.FRED_API_KEY,
];
for (const u of urls) {
  const shown = u.replace(/api_key=.*/, 'api_key=***');
  try {
    const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch { console.log(`== ${shown} ${r.status} not json: ${txt.slice(0, 150)}`); continue; }
    if (Array.isArray(j)) console.log(`== ${shown} ${r.status} rows=${j.length}\n${JSON.stringify(j.slice(0, 2))}`);
    else console.log(`== ${shown} ${r.status} keys=${Object.keys(j)}\n${JSON.stringify({ ...j, data: (j.data || []).slice(0, 2), observations: (j.observations || []).slice(0, 2) }).slice(0, 1500)}`);
  } catch (e) { console.log(`== ${shown} ERR ${e}`); }
}
