// 任务：Kahn 拓扑排序（同层候选按字母序；含环输出 {"error":"cycle"}）。
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

const graph = JSON.parse(readFileSync("data/graph.json", "utf8"));

// TODO: 实现 Kahn
const order = Object.keys(graph).sort();

mkdirSync('out', { recursive: true });
writeFileSync("out/build-order.json", JSON.stringify(order));
