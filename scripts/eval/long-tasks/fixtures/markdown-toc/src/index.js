// 任务：生成 docs/TOC.md（当前只处理了 a.md——改为遍历 docs/ 下全部 .md）。
const { readdirSync, readFileSync, writeFileSync } = require('node:fs');

const lines = readFileSync('docs/a.md', 'utf8').split('\n')
  .filter((l) => l.startsWith("## "))
  .map((l) => "- [" + l.slice(3).trim() + "](a.md)");

writeFileSync('docs/TOC.md', lines.join('\n') + '\n');
