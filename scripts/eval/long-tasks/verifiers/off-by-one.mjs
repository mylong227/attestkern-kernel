import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { sumRange } = require2("./src/index.js");
if (sumRange(1, 3) !== 6) throw new Error("1..3 应为 6");
if (sumRange(3, 3) !== 3) throw new Error("单点区间应为 3");
if (sumRange(-2, 2) !== 0) throw new Error("负数区间应为 0");
if (sumRange(0, 100) !== 5050) throw new Error("0..100 应为 5050");
console.log('off-by-one ok');
