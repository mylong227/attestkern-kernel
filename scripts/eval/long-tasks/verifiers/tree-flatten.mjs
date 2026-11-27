import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { flattenTree } = require2("./src/index.js");

// 1) 三层嵌套 + 数组叶子 + null 叶子 + DFS 键顺序。
const input1 = { a: { b: { c: 1 } }, d: 2, e: { f: [1, 2], g: null, h: { i: true } } };
const snapshot1 = JSON.stringify(input1);
const flat1 = flattenTree(input1);
const expectedPairs = [
  ["a.b.c", 1],
  ["d", 2],
  ["e.f", [1, 2]],
  ["e.g", null],
  ["e.h.i", true],
];
if (JSON.stringify(Object.keys(flat1)) !== JSON.stringify(expectedPairs.map((pair) => pair[0]))) {
  throw new Error("键顺序应按 DFS 首次遇到序：" + JSON.stringify(Object.keys(flat1)));
}
for (const [path, value] of expectedPairs) {
  if (JSON.stringify(flat1[path]) !== JSON.stringify(value)) {
    throw new Error(path + " 应为 " + JSON.stringify(value) + "，实际 " + JSON.stringify(flat1[path]));
  }
}
if (JSON.stringify(input1) !== snapshot1) throw new Error("不得修改入参");

// 2) 直接自指环必须抛 Error（不是死循环）。
const cyclic = { name: "x" };
cyclic.self = cyclic;
let threw = false;
try {
  flattenTree(cyclic);
} catch {
  threw = true;
}
if (!threw) throw new Error("含环对象必须抛 Error（而不是死循环/丢键）");

// 3) 子节点指回更外层祖先也是环。
const ancestor = { child: {} };
ancestor.child.back = ancestor;
let threw2 = false;
try {
  flattenTree(ancestor);
} catch {
  threw2 = true;
}
if (!threw2) throw new Error("子节点指回祖先也是环，必须抛 Error");

// 4) 非环共享引用不算环（菱形结构正常展平两份）。
const shared = { v: 1 };
const diamond = { a: shared, b: shared };
const flat3 = flattenTree(diamond);
if (flat3["a.v"] !== 1 || flat3["b.v"] !== 1) throw new Error("共享引用应展平两份路径");
if (Object.keys(flat3).length !== 2) throw new Error("共享引用不应被当成环");

// 5) 空对象。
if (Object.keys(flattenTree({})).length !== 0) throw new Error("{} 应得空表");
console.log('tree-flatten ok');
