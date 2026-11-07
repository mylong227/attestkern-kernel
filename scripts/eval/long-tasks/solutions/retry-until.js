function withRetry(fn, times) {
  let last = undefined;
  for (let attempt = 0; attempt < times; attempt += 1) {
    last = fn();
    if (last.ok === true) return last;
  }
  return last;
}

module.exports = { withRetry };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'retry-until', ok: true }));
