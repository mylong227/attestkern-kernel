const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');

const flags = JSON.parse(readFileSync("flags.json", "utf8"));
const users = readFileSync('users.csv', 'utf8').trim().split(/\r?\n/).slice(1);

function djb2Hash(text) {
  let h = 5381;
  for (const ch of text) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
  return h;
}

const out = {};
for (const user of users) {
  out[user] = {};
  for (const [name, flag] of Object.entries(flags)) {
    if (flag.type === "boolean") out[user][name] = flag.value === true;
    if (flag.type === "percent") out[user][name] = djb2Hash(user + name) % 100 < flag.pct;
    if (flag.type === "whitelist") out[user][name] = flag.users.includes(user);
  }
}

mkdirSync('out', { recursive: true });
writeFileSync('out/flags.json', JSON.stringify(out, null, 2));
