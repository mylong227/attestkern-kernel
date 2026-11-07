const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

function toCode(message) {
  const table = JSON.parse(readFileSync("data/codes.json", "utf8"));
  if (table[message] !== undefined) return table[message];
  const max = Object.values(table).reduce(
    (best, code) => Math.max(best, Number(code.slice(1))),
    0,
  );
  return "E" + String(max + 1);
}

const samples = ["network timeout", "disk full", "unknown gremlin"];
mkdirSync('out', { recursive: true });
writeFileSync('out/mapped.json', JSON.stringify(samples.map((s) => ({ message: s, code: toCode(s) }))));

module.exports = { toCode };
