# deep-clone-bug

src/index.js 的 deepClone 应深拷贝任意 JSON 结构（对象/数组/标量），当前对嵌套数组直接引用了原数组。修复它，使 verify 的深比对全过。
