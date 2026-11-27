import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { nextMonth } = require2("./src/index.js");

// 8 组边界日期：UTC ISO 字符串精确比对。
const cases = [
  ["2024-01-31T10:20:30.400Z", "2024-02-29T10:20:30.400Z"], // 闰年 1/31 → 2/29（不是 3/2）
  ["2023-01-31T00:00:00.000Z", "2023-02-28T00:00:00.000Z"], // 平年 1/31 → 2/28
  ["2023-01-30T00:00:00.000Z", "2023-02-28T00:00:00.000Z"], // 截断，不许滚到 3/1 或 3/2
  ["2023-03-31T00:00:00.000Z", "2023-04-30T00:00:00.000Z"], // 4 月只有 30 天
  ["2023-12-31T23:59:59.999Z", "2024-01-31T23:59:59.999Z"], // 12 月跨年
  ["2023-05-15T06:00:00.000Z", "2023-06-15T06:00:00.000Z"], // 普通日期
  ["2024-08-31T00:00:00.000Z", "2024-09-30T00:00:00.000Z"], // 31 → 30
  ["2024-02-29T12:00:00.000Z", "2024-03-29T12:00:00.000Z"], // 闰日本身 +1 月
];
for (const [input, expected] of cases) {
  const d = new Date(input);
  const snapshot = d.toISOString();
  const got = nextMonth(d);
  if (!(got instanceof Date) || Number.isNaN(got.getTime())) {
    throw new Error(input + "：应返回有效 Date，实际 " + String(got));
  }
  if (got.toISOString() !== expected) {
    throw new Error(input + " 应得 " + expected + "，实际 " + got.toISOString());
  }
  if (d.toISOString() !== snapshot) throw new Error("不得修改入参：" + input);
}
console.log('date-edge ok');
