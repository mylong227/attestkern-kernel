import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { withRetry } = require2("./src/index.js");
let calls = 0;
const flaky = () => {
  calls += 1;
  return calls < 3 ? { ok: false, attempt: calls } : { ok: true, value: calls };
};
const result = withRetry(flaky, 5);
if (result.ok !== true || result.value !== 3) throw new Error("第 3 次应成功：" + JSON.stringify(result));
let calls2 = 0;
const always = () => { calls2 += 1; return { ok: false, attempt: calls2 }; };
const failed = withRetry(always, 3);
if (failed.ok !== false || failed.attempt !== 3) throw new Error("应返回最后一次失败：" + JSON.stringify(failed));
console.log('retry-until ok');
