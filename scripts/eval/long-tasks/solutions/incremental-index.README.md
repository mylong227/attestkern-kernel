# incremental-index 参考解

关键决策：

1. **增量路径**：`upsert` = `dropDoc(旧 tokens)` + `addDoc(新 tokens)`；`remove` = `dropDoc`。
   只触碰该文档的 distinct 词，不再遍历全库——op 计数从 O(全库词数) 降到 O(单文档词数)。
2. **先清后写**：覆盖文档前先清旧词贡献（否则旧词 posting 残留，与 oracle 立刻不一致）；
   `dropDoc` 清空 posting 后删除空 posting，保证后续查询与全量重建等价。
3. **remove 幂等**：文档不存在时直接返回、不产生任何 op。
4. **契约保持**：opLog 每「写/清一条倒排记录」push 该词一次（distinct 词计），query 不 push；
   分词、计数、排序（count 降序、docId 升序）与 fixture/oracle 完全一致。
