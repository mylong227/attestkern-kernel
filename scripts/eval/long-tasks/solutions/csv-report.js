const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

const rows = ["data/sales-1.csv", "data/sales-2.csv"].flatMap((file) =>
  readFileSync(file, "utf8").trim().split("\n").slice(1)
    .map((line) => { const [region, amount] = line.split(","); return { region, amount: Number(amount) }; }),
);

const byRegion = {};
let total = 0;
for (const row of rows) {
  total += row.amount;
  byRegion[row.region] = (byRegion[row.region] ?? 0) + row.amount;
}

const sorted = {};
for (const region of Object.keys(byRegion).sort()) sorted[region] = byRegion[region];

mkdirSync('out', { recursive: true });
writeFileSync('out/summary.json', JSON.stringify({ total, byRegion: sorted }, null, 2));
