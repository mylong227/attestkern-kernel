const { readFileSync, readdirSync, mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const state = JSON.parse(readFileSync("state.json", "utf8"));
const files = readdirSync('migrations').filter((f) => f.endsWith('.json')).sort();
for (const file of files) {
  for (const op of JSON.parse(readFileSync(join("migrations", file), "utf8"))) {
    if (op.op === "rename") {
      const segments = op.from.split(".");
      const last = segments.pop();
      let node = state;
      for (const s of segments) node = node[s];
      node[op.to.split(".").pop()] = node[last];
      delete node[last];
    }
    if (op.op === "set") {
      const segments = op.path.split(".");
      let node = state;
      for (let i = 0; i < segments.length - 1; i += 1) node = node[segments[i]];
      node[segments[segments.length - 1]] = op.value;
    }
  }
}

mkdirSync('out', { recursive: true });
writeFileSync('out/final.json', JSON.stringify(state, null, 2));
