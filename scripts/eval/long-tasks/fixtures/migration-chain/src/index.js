// 任务：按序应用全部迁移（当前只应用了 001）。
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

const state = JSON.parse(readFileSync("state.json", "utf8"));
const m1 = JSON.parse(readFileSync('migrations/001.json', 'utf8'));
for (const op of m1) {
  if (op.op === "rename") { state[op.to] = state[op.from]; delete state[op.from]; }
  if (op.op === "set") state[op.path] = op.value;
}

mkdirSync('out', { recursive: true });
writeFileSync('out/final.json', JSON.stringify(state, null, 2));
