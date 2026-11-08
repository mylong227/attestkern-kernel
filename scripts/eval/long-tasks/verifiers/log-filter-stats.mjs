import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
const stats = JSON.parse(readFileSync('out/stats.json', 'utf8'));
if (stats.total !== 5) throw new Error("total 应为 5");
if (stats.byLevel.INFO !== 3 || stats.byLevel.WARN !== 1 || stats.byLevel.ERROR !== 1) throw new Error("byLevel 不符");
if (stats.slowest.path !== "/d" || stats.slowest.ms !== 340) throw new Error("slowest 不符");
console.log('log-filter-stats ok');
