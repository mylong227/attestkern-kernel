import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { migrateV1toV2 } = require2("./src/index.js");

// 1) 全量迁移：改名 + falsy 保留 + 未知字段保留 + 缺省补齐。
const v1 = {
  name: "widget",
  created: "2024-01-01T00:00:00.000Z",
  price: 0, // falsy：不得被覆盖，也不许丢
  note: "", // falsy
  active: false, // falsy
  legacy_id: 42, // 未知字段
  extra: { deep: [1, { keep: true }] }, // 未知字段（嵌套）
};
const snapshot = JSON.stringify(v1);
const v2 = migrateV1toV2(v1);
const expected = {
  name: "widget",
  createdAt: "2024-01-01T00:00:00.000Z",
  price: 0,
  note: "",
  active: false,
  legacy_id: 42,
  extra: { deep: [1, { keep: true }] },
  status: "active",
  tags: [],
};
if (Object.keys(v2).length !== Object.keys(expected).length) {
  throw new Error("迁移后键数不符（未知字段可能被丢了）：" + JSON.stringify(Object.keys(v2)));
}
for (const [key, value] of Object.entries(expected)) {
  if (JSON.stringify(v2[key]) !== JSON.stringify(value)) {
    throw new Error(key + " 应为 " + JSON.stringify(value) + "，实际 " + JSON.stringify(v2[key]));
  }
}
if (!("status" in v2) || !("tags" in v2)) throw new Error("缺省字段必须补齐");
if (!("createdAt" in v2) || "created" in v2) throw new Error("created 必须改名为 createdAt");
if (JSON.stringify(v1) !== snapshot) throw new Error("不得修改入参");

// 2) 已有 falsy 的 status/tags 不得被缺省覆盖。
const v2b = migrateV1toV2({ name: "x", created: "2020-01-01", status: "", tags: null, price: 0 });
if (v2b.status !== "") throw new Error("已有 '' 的 status 不得被缺省覆盖");
if (v2b.tags !== null) throw new Error("已有 null 的 tags 不得被缺省覆盖");

// 3) created 缺失 → 不产出 createdAt 键；缺省仍补齐。
const v2c = migrateV1toV2({ name: "y" });
if ("createdAt" in v2c) throw new Error("created 缺失时不应产出 createdAt 键");
if (v2c.status !== "active" || JSON.stringify(v2c.tags) !== "[]") throw new Error("缺省仍应补齐");

// 4) 未知字段整体带过去（含数组与布尔）。
const v2d = migrateV1toV2({ name: "z", created: "2021-06-01", flags: [true, false], mode: "legacy" });
if (JSON.stringify(v2d.flags) !== "[true,false]" || v2d.mode !== "legacy") {
  throw new Error("未知字段必须原样保留");
}
console.log('schema-migrate ok');
