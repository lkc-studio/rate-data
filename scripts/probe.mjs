const UA={'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'};
const KEY=process.env.FRED_API_KEY;
async function show(label,url,n=1500,opts={}){try{const r=await fetch(url,{headers:{...UA,...(opts.h||{})}});const t=await r.text();console.log(`\n=== ${label} ${r.status} ${t.length}B ${url}\n`+(opts.f?opts.f(t):t.slice(0,n)))}catch(e){console.log(`\n=== ${label} FAIL ${url} ${e.message}`)}}
const head=(t)=>{const l=t.split(/\r?\n/);return l.slice(0,12).join('\n')+'\n...\n'+l.slice(-4).join('\n')};
for(const f of ['1.4M.csv','1.4A.csv','1.4Q.csv','1.4.csv'])await show('RVD '+f,'https://www.rvd.gov.hk/datagovhk/'+f,0,{f:head});
if(KEY){for(const q of ['Hong Kong residential property prices','Taiwan discount rate','Taiwan house price','Taiwan interest rate']){await show('FRED search '+q,`https://api.stlouisfed.org/fred/series/search?search_text=${encodeURIComponent(q)}&api_key=${KEY}&file_type=json&limit=8`,0,{f:t=>{try{return JSON.parse(t).seriess.map(s=>`${s.id} | ${s.title} | ${s.frequency_short} ${s.observation_start}->${s.observation_end}`).join('\n')}catch{return t.slice(0,300)}}})}}
await show('CCL page','https://hk.centanet.com/CCI/index',0,{f:t=>[...t.matchAll(/(src|href)="([^"]+)"/g)].map(m=>m[2]).filter(s=>/\.js|api|json/i.test(s)).slice(0,40).join('\n')+'\n'+t.slice(0,800)});
await show('data.gov.tw 重貼現率','https://data.gov.tw/api/v2/rest/dataset?q='+encodeURIComponent('重貼現率'),2000);
await show('data.gov.tw 住宅價格指數','https://data.gov.tw/api/v2/rest/dataset?q='+encodeURIComponent('住宅價格指數'),2000);
await show('data.gov.tw 房價指數','https://data.gov.tw/api/v2/rest/dataset?q='+encodeURIComponent('房價指數'),2000);
await show('CBC rates page','https://www.cbc.gov.tw/tw/lp-640-1.html',0,{f:t=>[...t.matchAll(/href="([^"]+)"[^>]*>([^<]{0,60})/g)].filter(m=>/利率|貼現|csv|xls/i.test(m[2]+m[1])).slice(0,30).map(m=>m[1]+' '+m[2]).join('\n')});
await show('Sinyi index','https://www.sinyinews.com.tw/quarterly',0,{f:t=>[...t.matchAll(/(src|href)="([^"]+)"/g)].map(m=>m[2]).filter(s=>/api|json|xls|csv|quarter/i.test(s)).slice(0,30).join('\n')+'\n'+t.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').slice(0,800)});
