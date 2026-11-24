import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const run = () => execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
run();
const order = JSON.parse(readFileSync('out/build-order.json', 'utf8'));
if (JSON.stringify(order) !== JSON.stringify(["db", "router", "app", "util"])) throw new Error("拓扑序不符：" + JSON.stringify(order));
const original = readFileSync('data/graph.json', 'utf8');
try { writeFileSync('data/graph.json', JSON.stringify({ a: ["b"], b: ["a"] })); run(); } finally { writeFileSync('data/graph.json', original); }
const cyclic = JSON.parse(readFileSync('out/build-order.json', 'utf8'));
if (cyclic.error !== 'cycle') throw new Error("环检测应输出 error:cycle：" + JSON.stringify(cyclic));
console.log('dep-order ok');
