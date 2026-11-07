# batch-rename 参考解

对 data/notes/ 下 4 个 .txt 文件生成改名清单并执行：out/manifest.json 为数组 [{"from": 原文件名, "to": 新文件名}]（新名 = 去扩展名、空格转连字符、全小写、保留 .txt），并把改名后的文件复制到 out/renamed/<新名>（内容原样）。当前程序什么都没做。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
