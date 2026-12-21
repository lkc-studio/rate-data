const UA={'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36','accept':'application/json, text/plain, */*'};
const get=async(u,h={})=>{const r=await fetch(u,{headers:{...UA,...h}});return [r.status,await r.text()]};
const p=(...a)=>console.log(...a);
const [,html]=await get('https://hk.centanet.com/CCI/index');
const cfg=[...html.matchAll(/(centanet\w*Api|[a-zA-Z]+BaseApi)\s*:\s*"([^"]+)"/g)].map(m=>m[1]+'='+m[2]);p('cfg',[...new Set(cfg)].join('\n'));
const bases=[...new Set([...html.matchAll(/https?:\\u002F\\u002F[^"]+|https?:\/\/[a-z0-9.\-]*centanet[^"\s]*/g)].map(m=>m[0].replace(/\\u002F/g,'/')))].slice(0,30);p('urls\n'+bases.join('\n'));
const cands=[...new Set(cfg.map(c=>c.split('=')[1]))];
for(const b of cands){for(const path of ['/api/Index/CCLChart','/api/Index/CCL']){try{const [s,t]=await get(b.replace(/\/$/,'')+path,{origin:'https://hk.centanet.com',referer:'https://hk.centanet.com/CCI/index'});p('\n###',s,b+path,t.length,'\n',t.slice(0,1200))}catch(e){p('x',b+path,e.message)}}}
const [s2,c]=await get('https://www.cbc.gov.tw/tw/lp-640-1-1-20.html');const tx=c.replace(/<script[\s\S]*?<\/script>/g,'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');const i=tx.indexOf('生效');p('\n=== CBC',tx.slice(i-200,i+2500));p([...c.matchAll(/href="([^"]*(?:cp-640|lp-640)[^"]*)"/g)].map(m=>m[1]).slice(0,30).join('\n'));
const [s3,sy]=await get('https://www.sinyinews.com.tw/quarterly');const sx=sy.replace(/<script[\s\S]*?<\/script>/g,'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');const k=sx.search(/\d{2,3}\.\d{2}/);p('\n=== sinyi nums',sx.slice(Math.max(0,k-800),k+1500));
