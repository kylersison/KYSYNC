import { chartLevel } from './src/rating.js';
import { normalizeChart } from './src/chart.js';
import { buildDemoChart } from './src/demoSong.js';
import fs from 'node:fs';
const charts = { demo: normalizeChart(buildDemoChart()), example: normalizeChart(JSON.parse(fs.readFileSync('charts/example.json','utf8'))) };
for (const [k,c] of Object.entries(charts)) for (const mode of ['difficulties','drum']) for (const d of ['easy','medium','hard','expert'])
  console.log(k, mode, d, c[mode][d].length, JSON.stringify(chartLevel(c[mode][d], c)));
const c = charts.demo; for (const [n,p] of Object.entries(c.instruments||{})) for (const d of ['easy','expert']) console.log('demo inst',n,d,JSON.stringify(chartLevel(p.difficulties[d], c)));
