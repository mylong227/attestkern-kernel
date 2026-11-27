import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { classify, NetworkError, ValidationError } = require2("./src/index.js");

const assertRow = (input, expectedCode) => {
  const out = classify(input);
  if (typeof out !== "object" || out === null) throw new Error("classify 应返回对象");
  if (!Object.prototype.hasOwnProperty.call(out, "code")) throw new Error("code 字段必须存在（机读）");
  if (out.code !== expectedCode) throw new Error("code 应为 " + expectedCode + "，实际 " + String(out.code));
  if (typeof out.message !== "string" || out.message === "") throw new Error("message 必须是非空字符串，实际 " + JSON.stringify(out.message));
  return out;
};

// 1) NetworkError → NETWORK，cause 保留原输入。
const e1 = new NetworkError("连不上");
const r1 = assertRow(e1, "NETWORK");
if (r1.cause !== e1) throw new Error("cause 应保留原输入引用");

// 2) ValidationError → VALIDATION。
const e2 = new ValidationError("字段非法");
const r2 = assertRow(e2, "VALIDATION");
if (r2.cause !== e2) throw new Error("cause 应保留原输入引用");

// 3) 普通 Error → UNKNOWN，cause 是原对象。
const e3 = new Error("普通错误");
const r3 = assertRow(e3, "UNKNOWN");
if (r3.cause !== e3) throw new Error("普通 Error 的 cause 应是原对象");

// 4) 非 Error：字符串/数字 → UNKNOWN，cause 原值。
const r4 = assertRow("裸字符串错误", "UNKNOWN");
if (r4.cause !== "裸字符串错误") throw new Error("非 Error 输入 cause 应原值保留");
assertRow(42, "UNKNOWN");

// 5) undefined → UNKNOWN，message 非空，cause === undefined。
const r5 = assertRow(undefined, "UNKNOWN");
if (r5.cause !== undefined) throw new Error("undefined 输入 cause 应是 undefined");

// 6) 嵌套 cause 保留原对象引用。
const nested = { errno: -1 };
const e6 = new Error("包装错误", { cause: nested });
const r6 = assertRow(e6, "UNKNOWN");
if (r6.cause !== nested) throw new Error("嵌套 cause 必须保留原对象引用");

// 7) code 恒在枚举内（null 输入也不许给出任意字符串）。
const r7 = classify(null);
assertRow(null, "UNKNOWN");
if (!["NETWORK", "VALIDATION", "UNKNOWN"].includes(r7.code)) throw new Error("code 必须在枚举内");
console.log('error-taxonomy ok');
