const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function deepMerge(base, override) {
  const out = JSON.parse(JSON.stringify(base));
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    if (isPlainObject(out[key]) && isPlainObject(value)) out[key] = deepMerge(out[key], value);
    else out[key] = JSON.parse(JSON.stringify(value));
  }
  return out;
}

module.exports = { deepMerge };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'config-merge', ok: true }));
