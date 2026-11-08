const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

function parseIni(text) {
  const result = {};
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.slice(1, -1);
      result[section] = {};
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    result[section][key] = value;
  }
  return result;
}

mkdirSync('out', { recursive: true });
writeFileSync('out/config.json', JSON.stringify(parseIni(readFileSync('config.ini', 'utf8')), null, 2));

module.exports = { parseIni };
