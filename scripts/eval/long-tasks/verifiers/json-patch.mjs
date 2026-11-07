import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { applyPatch } = require2("./src/index.js");
const doc = { a: 1, list: ["x", "y"], nested: { deep: "v" } };
const out = applyPatch(doc, [
  { op: "add", path: "/b", value: 2 },
  { op: "replace", path: "/a", value: 9 },
  { op: "copy", from: "/a", path: "/aCopy" },
  { op: "move", from: "/nested/deep", path: "/deep2" },
  { op: "remove", path: "/list/0" },
  { op: "test", path: "/a", value: 9 },
]);
if (out.a !== 9 || out.b !== 2 || out.aCopy !== 9) throw new Error("add/replace/copy 不符");
if (out.deep2 !== "v" || out.nested.deep !== undefined) throw new Error("move 不符");
if (JSON.stringify(out.list) !== JSON.stringify(["y"])) throw new Error("remove 不符");
if (doc.a !== 1 || doc.list.length !== 2) throw new Error("不得修改入参");
assert_test_failure();
function assert_test_failure() {
  try {
    applyPatch({ a: 1 }, [{ op: "test", path: "/a", value: 2 }]);
    throw new Error("test 不匹配应抛错");
  } catch (error) {
    if (!String(error.message).includes("test 失败")) throw error;
  }
}
console.log('json-patch ok');
