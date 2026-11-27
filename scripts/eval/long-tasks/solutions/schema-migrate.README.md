# schema-migrate 参考解

src/index.js 的完整 migrateV1toV2(doc)：created→createdAt 改名、未知字段原样保留、缺省只补缺失键（status='active'、tags=[]）、不改入参。验收器给带未知字段与 falsy 值的文档断言。

## 陷阱点

- 未知字段必须原样保留——白名单重组直接挂。
- 缺省只补**缺失**键：已有 status:''、tags:null、price:0 等 falsy 值不得被 `if (!doc[k])` 覆盖。
- created 缺失时不产出 createdAt 键。
- 返回新对象不修改入参。
