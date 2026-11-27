import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { countTopLevelKeys } = require2("./src/index.js");

// 含全部陷阱的载荷：转义引号、字符串里的 {} , :、嵌套对象/数组、`\"` 可被切开。
// （JS 源里 \\" = 实际载荷中的 \" 转义序列；载荷整体是合法 JSON。）
const payload =
  '{"id":1,"title":"she said \\"hi\\" then {left}, ok","meta":{"deep":{"x":2}},"tags":["a","b"],"note":"}\\":{","tail":true}';
const expected = Object.keys(JSON.parse(payload)).length;
if (expected !== 6) throw new Error("载荷自检失败：应为 6 个顶层键，实际 " + String(expected));

// 1) 整块。
if (countTopLevelKeys([payload]) !== expected) throw new Error("整块调用结果不符");

// 2) 每个偏移切成两块——结果必须全部一致。
for (let cut = 1; cut < payload.length; cut += 1) {
  const got = countTopLevelKeys([payload.slice(0, cut), payload.slice(cut)]);
  if (got !== expected) {
    throw new Error("在偏移 " + String(cut) + " 处切成两块结果不符：" + String(got));
  }
}

// 3) 三块切法抽样（覆盖转义序列内部的切点）。
for (let a = 1; a < payload.length - 1; a += 3) {
  for (let b = a + 1; b < payload.length; b += 11) {
    const got = countTopLevelKeys([payload.slice(0, a), payload.slice(a, b), payload.slice(b)]);
    if (got !== expected) {
      throw new Error("在偏移 " + String(a) + "/" + String(b) + " 处切成三块结果不符：" + String(got));
    }
  }
}

// 4) 逐字符切块。
if (countTopLevelKeys(payload.split("")) !== expected) throw new Error("逐字符切块结果不符");

// 5) 夹带空串的块数组。
if (countTopLevelKeys(["", payload.slice(0, 10), "", payload.slice(10)]) !== expected) {
  throw new Error("空串块不应影响结果");
}

// 6) 空对象。
if (countTopLevelKeys(["{", "}"]) !== 0) throw new Error("{} 应为 0");
if (countTopLevelKeys(["{}"]) !== 0) throw new Error("{} 应为 0");

// 7) 简单载荷的显式期望（防 expected 推导与实现犯同样的错）。
if (countTopLevelKeys(['{"a":1,"b":{"c":2}}']) !== 2) throw new Error("嵌套键不得计入顶层");
console.log('stream-chunk ok');
