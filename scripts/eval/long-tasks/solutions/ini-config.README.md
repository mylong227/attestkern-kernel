# ini-config 参考解

实现最小 INI 解析器：src/index.js 导出 parseIni(text)，支持 [section] 段、key=value、忽略空行与以 # 开头的注释行，值按字符串保留、去首尾空白。config.ini 有三个段共 6 个键。另外把解析结果写出到 out/config.json（JSON 格式）。当前 parseIni 未实现。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
