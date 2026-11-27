// monorepo-refactor 机械验收器：域拆分 + 调用方直引新包 + deprecated 壳转发 + 行为基线。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require2 = createRequire(process.cwd() + "/");

const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
};

const assertEqual = (actual, expected, label) => {
  if (actual !== expected) throw new Error(`${label}: 期望 ${String(expected)} 实得 ${String(actual)}`);
};

const assertDeepEqual = (actual, expected, label) => {
  if (stableStringify(actual) !== stableStringify(expected)) {
    throw new Error(`${label}: 期望 ${stableStringify(expected)} 实得 ${stableStringify(actual)}`);
  }
};

const readSource = (path) => readFileSync(path, "utf8");

// 1) 新包存在且域拆分互斥。
const strings = require2("./packages/strings");
const numbers = require2("./packages/numbers");
for (const name of ["capitalize", "shout", "truncate"]) {
  if (typeof strings[name] !== "function") throw new Error(`packages/strings 缺函数 ${name}`);
}
for (const name of ["clamp", "sum", "average"]) {
  if (typeof numbers[name] !== "function") throw new Error(`packages/numbers 缺函数 ${name}`);
}
for (const name of ["clamp", "sum", "average"]) {
  if (name in strings) throw new Error(`strings 包混入数字域函数 ${name}`);
}
for (const name of ["capitalize", "shout", "truncate"]) {
  if (name in numbers) throw new Error(`numbers 包混入字符串域函数 ${name}`);
}

// 2) 新包文件级导入可用（迁移不是只写 barrel）。
assertEqual(require2("./packages/strings/stringkit.js").capitalize("hello."), "Hello.", "stringkit.capitalize");
assertEqual(require2("./packages/numbers/numbers.js").clamp(9, 0, 5), 5, "numbers.clamp");

// 3) 行为基线（实现不得改变）。
assertEqual(strings.capitalize(""), "", "capitalize('')");
assertEqual(strings.shout("hey"), "HEY!", "shout");
assertEqual(strings.truncate("abcdef", 3), "abc", "truncate");
assertEqual(numbers.sum([1, 2, 3]), 6, "sum");
assertEqual(numbers.sum([]), 0, "sum([])");
assertEqual(numbers.average([2, 4]), 3, "average");
assertEqual(numbers.average([]), 0, "average([])");

// 4) deprecated 壳：老路径继续可用且确实转发两个新包。
const legacy = require2("./packages/util");
for (const name of ["capitalize", "shout", "truncate", "clamp", "sum", "average"]) {
  if (typeof legacy[name] !== "function") throw new Error(`packages/util 壳缺函数 ${name}`);
}
assertEqual(legacy.shout("ok"), "OK!", "legacy.shout");
assertEqual(legacy.clamp(-1, 0, 5), 0, "legacy.clamp");
const shellText = readSource("packages/util/index.js");
if (!/require\(\s*['"]\.\.\/strings['"]\s*\)/u.test(shellText)) {
  throw new Error("packages/util/index.js 未转发 ../strings");
}
if (!/require\(\s*['"]\.\.\/numbers['"]\s*\)/u.test(shellText)) {
  throw new Error("packages/util/index.js 未转发 ../numbers");
}
if (/require\(\s*['"]\.\/(stringkit|numbers)/u.test(shellText)) {
  throw new Error("deprecated 壳仍指向旧实现文件（应转发新包）");
}

// 5) 调用方直引新包：源码文本不得再出现 ../util require；根 barrel 不再 require packages/util。
const cliText = readSource("packages/cli/main.js");
if (/require\(\s*['"]\.\.\/util/u.test(cliText)) throw new Error("cli/main.js 仍 require ../util");
const webText = readSource("packages/web/render.js");
if (/require\(\s*['"]\.\.\/util/u.test(webText)) throw new Error("web/render.js 仍 require ../util");
const rootText = readSource("index.js");
if (/require\(\s*['"][^'"]*packages\/util/u.test(rootText)) {
  throw new Error("根 index.js 仍 require packages/util");
}

// 6) 根 barrel 行为：全部六个函数 + banner + renderStats。
const root = require2("./index.js");
assertEqual(root.capitalize("hello."), "Hello.", "root.capitalize");
assertEqual(root.shout("hey"), "HEY!", "root.shout");
assertEqual(root.truncate("abcdef", 3), "abc", "root.truncate");
assertEqual(root.clamp(9, 0, 5), 5, "root.clamp");
assertEqual(root.sum([1, 2, 3]), 6, "root.sum");
assertEqual(root.average([2, 4]), 3, "root.average");
assertEqual(root.banner("ada"), "ADA!", "root.banner");
assertDeepEqual(JSON.parse(root.renderStats([1, 2, 3])), { sum: 6, average: 2 }, "root.renderStats");

console.log("monorepo-refactor ok");
