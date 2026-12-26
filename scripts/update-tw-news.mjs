import { mkdirSync, writeFileSync } from 'node:fs';
const OUT = process.argv[2]; mkdirSync(OUT + '/text', { recursive: true });
const U = { gov: 'https://www.gov.tw/govnews.json', mof: 'https://www.mof.gov.tw/Rss/384fb3077bb349ea973e7fc6f13b6974', fsc: 'https://www.fsc.gov.tw/RSS/Messages?serno=201202290009&language=chinese', ey: 'https://www.ey.gov.tw/NewOpenData/JSON/154' };
for (const [k, u] of Object.entries(U)) {
  try {
    const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(120000) });
    const b = Buffer.from(await r.arrayBuffer());
    console.log(k, r.status, r.headers.get('content-type'), b.length, r.headers.get('last-modified'));
    writeFileSync(`${OUT}/${k}.txt`, b.subarray(0, 30e6));
  } catch (e) { console.log(k, e.message, e.cause?.code ?? e.cause?.message); }
}
