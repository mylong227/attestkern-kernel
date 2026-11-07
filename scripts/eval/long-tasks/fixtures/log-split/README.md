# log-split

把 data/app.log 按levelname 拆分：ERROR 行写入 out/errors.log，WARN 行写入 out/warns.log（均保持原顺序、保留整行、结尾换行）。当前 src/index.js 只拆了 ERROR，请补全 WARN。
