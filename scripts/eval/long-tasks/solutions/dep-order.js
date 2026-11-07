const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

const graph = JSON.parse(readFileSync("data/graph.json", "utf8"));

const indegree = {};
const dependents = {};
for (const [node, deps] of Object.entries(graph)) {
  indegree[node] ??= 0;
  for (const dep of deps) {
    indegree[node] += 1;
    (dependents[dep] ??= []).push(node);
  }
}

let ready = Object.keys(graph).filter((node) => (indegree[node] ?? 0) === 0).sort();
const order = [];
while (ready.length > 0) {
  const node = ready.shift();
  order.push(node);
  for (const next of dependents[node] ?? []) {
    indegree[next] -= 1;
    if (indegree[next] === 0) ready.push(next);
  }
  ready.sort();
}

const result = order.length === Object.keys(graph).length ? order : { error: "cycle" };

mkdirSync('out', { recursive: true });
writeFileSync("out/build-order.json", JSON.stringify(result));
