#!/usr/bin/env node
/**
 * Pre-sale housing projects filed with the ministry (本期預售屋建案備查資料, data.gov.tw 176351, 政府資料開放授權條款第 1 版), for the
 * free Taiwan housing app (hktw-free). Node 20+:  node scripts/update-tw-presale.mjs OUTDIR
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const OUT = process.argv[2];
if (!OUT) throw new Error('usage: update-tw-presale.mjs OUTDIR');
const FILE = 'https://plvr.land.moi.gov.tw/opendata/lvr_buildcasecsv.zip';

const dir = mkdtempSync(join(tmpdir(), 'presale-'));
const zip = join(dir, 'x.zip');
execFileSync('curl', ['-sSfL', '--retry', '3', '-m', '180', '-A', 'Mozilla/5.0 (rate-data updater)', '-o', zip, FILE], { stdio: 'inherit' });
execFileSync('unzip', ['-qo', zip, '-d', join(dir, 'f')], { stdio: 'inherit' });
execFileSync('unzip', ['-l', zip], { stdio: 'inherit' });
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const files = walk(join(dir, 'f'));
mkdirSync(OUT, { recursive: true });
for (const f of files.filter((x) => /\.csv$/i.test(x)).slice(0, 3)) console.log('----', basename(f), statSync(f).size, '\n' + readFileSync(f, 'utf8').split('\n').slice(0, 7).join('\n'));
writeFileSync(join(OUT, 'index.json'), '{}');
