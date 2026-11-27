# schema-migrate

实现 `migrateV1toV2(doc)`（src/index.js 导出）：v1 文档迁到 v2。

1. 改名：`created` → `createdAt`（值原样带过去）；doc 没有 `created` 时，结果**不出现** `createdAt` 键。
2. 缺省补齐（**只补缺失键**，已有 falsy 值不许覆盖）：`status` 缺省 `'active'`；`tags` 缺省 `[]`。
3. **未知字段必须原样保留**到结果（不在已知清单里的键，含嵌套结构与值，不许白名单过滤丢掉）。
4. 其余已知字段（name/price/note/active）原样保留。
5. 返回新对象，**不修改入参**。

常见错误写法：白名单重组丢未知字段；`if (!doc[k]) doc[k] = def` 把已有 falsy 值覆盖掉。
