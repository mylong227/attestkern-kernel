const { readdirSync, readFileSync, mkdirSync, writeFileSync, copyFileSync } = require('node:fs');
const { join } = require('node:path');

const files = readdirSync('data/notes').filter((f) => f.endsWith('.txt')).sort();
const manifest = files.map((from) => ({
  from,
  to: from.replace(/\.txt$/u, '').replaceAll(' ', '-').toLowerCase() + '.txt',
}));

mkdirSync('out/renamed', { recursive: true });
for (const item of manifest) {
  copyFileSync(join('data/notes', item.from), join('out/renamed', item.to));
}
writeFileSync('out/manifest.json', JSON.stringify(manifest, null, 2));
