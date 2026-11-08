const { readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const files = readdirSync('docs').filter((f) => f.endsWith('.md') && f !== 'TOC.md').sort();
const lines = files.flatMap((file) =>
  readFileSync(join('docs', file), 'utf8').split(/\r?\n/)
    .filter((l) => l.startsWith("## "))
    .map((l) => "- [" + l.slice(3).trim() + "](" + file + ")"),
);

writeFileSync('docs/TOC.md', lines.join('\n') + '\n');
