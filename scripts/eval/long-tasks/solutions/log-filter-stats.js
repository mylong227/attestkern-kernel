const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

const lines = readFileSync('data/req.log', 'utf8').trim().split(/\r?\n/);
const pattern = /^\[(\w+)\] (\S+) (\d+)$/u;
const stats = { total: lines.length, byLevel: {}, slowest: { path: "", ms: -1 } };
for (const line of lines) {
  const match = pattern.exec(line);
  if (match === null) continue;
  const [, level, path, ms] = match;
  stats.byLevel[level] = (stats.byLevel[level] ?? 0) + 1;
  if (Number(ms) > stats.slowest.ms) stats.slowest = { path, ms: Number(ms) };
}

mkdirSync('out', { recursive: true });
writeFileSync("out/stats.json", JSON.stringify(stats, null, 2));
