import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
const errors = readFileSync('out/errors.log', 'utf8');
const warns = readFileSync('out/warns.log', 'utf8');
if (!errors.includes("ERROR db timeout") || !errors.includes("ERROR cache miss burst")) throw new Error("errors.log 内容不符");
if (!warns.includes("WARN disk 81%") || !warns.includes("WARN slow query 900ms")) throw new Error("warns.log 内容不符");
if (warns.includes("INFO")) throw new Error("warns.log 混入了非 WARN 行");
console.log('log-split ok');
