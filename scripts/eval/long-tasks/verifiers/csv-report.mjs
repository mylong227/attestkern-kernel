import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
const summary = JSON.parse(readFileSync('out/summary.json', 'utf8'));
if (summary.total !== 845) throw new Error("total 应为 845，收到 " + summary.total);
const expected = { east: 300, north: 150, south: 275, west: 120 };
const keys = Object.keys(summary.byRegion);
if (JSON.stringify(keys) !== JSON.stringify(Object.keys(expected))) throw new Error("byRegion 键或顺序不符");
for (const [region, value] of Object.entries(expected)) {
  if (summary.byRegion[region] !== value) throw new Error(region + " 应为 " + value);
}
console.log('csv-report ok');
