# feature-flags

flags.json 定义特性开关（boolean / percent / whitelist 三类）。users.csv 每行一个用户名。src/index.js 应为每个用户评估全部开关并写出 out/flags.json（{"<user>": {"<flag>": true/false}}，用户按文件顺序）。percent 语义：(djb2Hash(user + flag) % 100) < pct，djb2Hash 起点 5381、乘 33 加码。当前只处理了 boolean 类。
