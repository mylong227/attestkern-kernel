# escape-bug 参考解

src/index.js 的 htmlEscape 应转义五个字符 & < > " '，当前漏了引号（会被属性注入）。修复它（& 必须最先转义避免双重转义）。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
