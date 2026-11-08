const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const lines = readFileSync('data/app.log', 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '');

mkdirSync('out', { recursive: true });
writeFileSync('out/errors.log', lines.filter((l) => l.startsWith('ERROR ')).join('\n') + '\n');
writeFileSync('out/warns.log', lines.filter((l) => l.startsWith('WARN ')).join('\n') + '\n');
