const g=async u=>{for(let i=0;i<3;i++)try{const r=await fetch(u,{headers:{'user-agent':'Mozilla/5.0 (rate-data updater)'},signal:AbortSignal.timeout(40000)});return [r.status,await r.text()]}catch(e){var x=e.message}return [0,x]};
const found=new Map();
for(const u of ['https://www.moi.gov.tw/News.aspx?n=9&sms=9009&page=1&PageSize=200','https://www.moi.gov.tw/News.aspx?n=9&sms=9009&page=2&PageSize=200','https://www.moi.gov.tw/News.aspx?n=9&sms=9009','https://www.moi.gov.tw/News.aspx?n=9&page=1&PageSize=200']){
 const [s,h]=await g(u);const a=[...h.matchAll(/<a\b[^>]*href="([^"]*News_Content[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map(m=>[m[1],m[0].replace(/<[^>]*>/g,' ').replace(/\s+/g,' ')+((m[0].match(/title="([^"]*)"/)||[])[1]??'')]);
 console.log('##',u,s,h.length,'links',a.length);for(const [l,t] of a){const m=/民國(\d+)年(\d+)月戶口統計資料分析/.exec(t);if(m)found.set(m[1]+'-'+m[2],l)}
}
console.log('##',[...found.keys()].join(' '));
for(const [k,l] of found){const [s,h]=await g(new URL(l.replace(/&amp;/g,'&'),'https://www.moi.gov.tw/').href);const t=h.replace(/<[^>]*>/g,'').replace(/\s+/g,'');const r=[...t.matchAll(/(出生數|死亡數)為([\d,]+)人.{0,60}?折合年粗(出生|死亡)率為(?:千分之)?([\d.]+)/g)].map(m=>m[1]+m[2]+':'+m[4]);console.log('    ',k,l,s,r.join(' | '))}
