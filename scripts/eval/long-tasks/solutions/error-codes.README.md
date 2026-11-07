# error-codes 参考解

data/codes.json 是「错误消息 → 稳定码」映射表。src/index.js 应导出 toCode(message)：精确匹配返回码；未匹配时按表内条目数递增生成新码（格式 E<number>，从现有最大编号 +1 起）并**不**写回映射表（纯函数）。out/mapped.json 输出三组样例消息的码。当前 toCode 未实现。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
