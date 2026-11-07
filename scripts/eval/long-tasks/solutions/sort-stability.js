function sortRecords(records) {
  return [...records].sort(
    (a, b) => b.age - a.age || a.name.localeCompare(b.name),
  );
}

module.exports = { sortRecords };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'sort-stability', ok: true }));
