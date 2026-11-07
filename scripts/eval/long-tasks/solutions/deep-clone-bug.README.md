# deep-clone-bug 参考解

src/index.js 的 deepClone 应深拷贝任意 JSON 结构（对象/数组/标量），当前对嵌套数组直接引用了原数组。修复它，使 verify 的深比对全过。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
