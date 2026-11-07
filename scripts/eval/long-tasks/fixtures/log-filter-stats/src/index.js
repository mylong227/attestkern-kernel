// 任务：统计 total / byLevel / slowest（规格见 README）。
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

const lines = readFileSync('data/req.log', 'utf8').trim().split('\n');

const stats = { total: lines.length, byLevel: {}, slowest: { path: "", ms: 0 } };
// TODO: 补全 byLevel 与 slowest

mkdirSync('out', { recursive: true });
writeFileSync("out/stats.json", JSON.stringify(stats, null, 2));
