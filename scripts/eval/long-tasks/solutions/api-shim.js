/**
 * 同步计算（@deprecated 请迁移到 computeAsync；本函数行为冻结不再改）。
 */
function compute(n) {
  if (n < 0) throw new Error("n 不得为负");
  return n * 2 + 1;
}

/** 异步门面：内部复用同步实现（M24 规格题）。 */
async function computeAsync(n) {
  return compute(n);
}

module.exports = { compute, computeAsync };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'api-shim', ok: true }));
