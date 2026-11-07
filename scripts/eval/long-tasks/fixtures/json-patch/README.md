# json-patch

实现 applyPatch(doc, ops)：支持 add/remove/replace/move/copy/test 六种操作（RFC 6902 子集，路径为 /a/b 形式，数组下标用数字段）。返回新文档（不修改入参）。当前未实现。
