# incremental-index

倒排索引（`src/index.js` 的 `SearchIndex`）目前每次 `upsert`/`remove` 都**全量重建** postings。
任务：改成增量更新，且查询结果与全量重建参照 `src/naiveOracle.js` 的 `NaiveOracle` 完全一致。

## API 契约（两个类一致）

- `new SearchIndex({ opLog })` / `new NaiveOracle({ opLog })`：`opLog` 可选数组；缺省时内部行为一致但不计数。
- `upsert(docId, text)`：写入/覆盖文档。增量实现必须**先清除该文档旧文本的全部词贡献，再写入
  新文本的词贡献**（覆盖文档时旧词残留即 bug）。
- `remove(docId)`：删除文档，必须**清空该文档的全部词贡献**（posting 残留即 bug）；
  文档不存在时为无操作。
- `query(term)`：返回包含该词的 docId 数组，**按出现次数降序、docId 升序**排列；无命中返回
  `[]`；每次返回新数组。

## 分词与计数

- 分词：`String(text).toLowerCase().match(/[a-z0-9]+/g)`，无匹配则为空数组。
- 计数：`count(term, docId)` = 该词在该文档当前文本中的出现次数。

## opLog 契约（验收会机械计数）

- 索引**每为一个词写/清一条倒排记录**就向注入的 `opLog` push 该词字符串一次
  （upsert = 旧文本 distinct 词数 + 新文本 distinct 词数；remove = 旧文本 distinct 词数；
  全量重建 = 全部文档 distinct 词数之和）。
- `query` 不得 push。
- 验收断言：同一操作序列下，增量实现的 opLog 长度 **严格小于** 全量重建（oracle）的一半。

## 验收命令

`node verify.mjs`（仓库根执行）：固定种子生成 200 步操作序列，两个实例同步执行；
每步后抽样对比查询结果，最后全词表对比 + op 计数上界断言。
