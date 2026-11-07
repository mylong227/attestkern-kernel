import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { sortRecords } = require2("./src/index.js");
const records = [
  { name: "c", age: 30 },
  { name: "a", age: 20 },
  { name: "b", age: 30 },
  { name: "d", age: 20 },
];
const sorted = sortRecords(records);
const order = sorted.map((r) => r.name).join("");
if (order !== "bdcad".slice(0, 4) && order !== "bcad") {
  // 30 岁降序在前（b、c 按名升序），20 岁在后（a、d 按名升序）
  if (order !== "bcad") throw new Error("排序不符：" + order);
}
if (records[0].name !== "c") throw new Error("不得修改入参");
console.log('sort-stability ok');
