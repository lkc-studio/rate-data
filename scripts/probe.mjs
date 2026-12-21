const UA={'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36','accept':'application/json, text/plain, */*'};
const get=async(u,h={},m='GET',b)=>{const r=await fetch(u,{headers:{...UA,...h},method:m,body:b});return [r.status,await r.text()]};
const p=(...a)=>console.log(...a);
const desc=(o,d=0)=>Object.entries(o).map(([k,v])=>'  '.repeat(d)+k+': '+(Array.isArray(v)?`[${v.length}] ${JSON.stringify(v.slice(0,2))}..${JSON.stringify(v.slice(-2))}`:v&&typeof v==='object'?'\n'+desc(v,d+1):JSON.stringify(v))).join('\n');
const H={origin:'https://hk.centanet.com',referer:'https://hk.centanet.com/CCI/index'};
let [,t]=await get('https://hk.centanet.com/centanetAPI/api/Index/CCLChart',H);p('CCLChart\n'+desc(JSON.parse(t)));
[,t]=await get('https://hk.centanet.com/centanetAPI/api/Index/CCL',H);const j=JSON.parse(t);p('CCL\n'+desc({ccl:j.ccl}).slice(0,1500));
const [s,c]=await get('https://www.cbc.gov.tw/tw/lp-640-1-1-20.html',{accept:'text/html'});const tx=c.replace(/<script[\s\S]*?<\/script>/g,'').replace(/<[^>]+>/g,' | ').replace(/[\s|]*\|[\s|]*/g,' | ');const k=tx.search(/\d\.\d{3}/);p('\n=== CBC',tx.slice(Math.max(0,k-1500),k+2500));
for(const q of ['房價指數','重貼現率']){try{const [s,r]=await get('https://data.gov.tw/api/v2/rest/dataset/search',{'content-type':'application/json'},'POST',JSON.stringify({query:q,page:1,size:10}));p('\n=== dgt',q,s,r.slice(0,1500))}catch(e){p(e.message)}}
