import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe', timeout: 15000 });
const order = JSON.parse(readFileSync('out/order.json', 'utf8'));
if (JSON.stringify(order) !== JSON.stringify(["a", "b", "c"])) throw new Error("顺序应 a,b,c：" + JSON.stringify(order));
console.log('async-race ok');
