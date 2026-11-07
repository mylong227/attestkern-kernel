// 任务：聚合两个 CSV 的销售额（当前只处理了第一个文件——补全它）。
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { mkdirSync: md } = require('node:fs');

const rows = readFileSync("data/sales-1.csv", "utf8").trim().split("\n").slice(1)
  .map((line) => { const [region, amount] = line.split(","); return { region, amount: Number(amount) }; });

const byRegion = {};
let total = 0;
for (const row of rows) {
  total += row.amount;
  byRegion[row.region] = (byRegion[row.region] ?? 0) + row.amount;
}

mkdirSync('out', { recursive: true });
writeFileSync('out/summary.json', JSON.stringify({ total, byRegion }, null, 2));
