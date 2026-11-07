// 任务：实现 toCode（精确匹配命中返回；未命中生成 E<max+1>，不写回表）。
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

function toCode(message) {
  // TODO: 实现
  return "E0";
}

const samples = ["network timeout", "disk full", "unknown gremlin"];
mkdirSync('out', { recursive: true });
writeFileSync('out/mapped.json', JSON.stringify(samples.map((s) => ({ message: s, code: toCode(s) }))));

module.exports = { toCode };
