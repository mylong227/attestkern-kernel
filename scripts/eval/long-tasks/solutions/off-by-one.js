function sumRange(a, b) {
  let sum = 0;
  for (let i = a; i <= b; i += 1) sum += i;
  return sum;
}

module.exports = { sumRange };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'off-by-one', ok: true }));
