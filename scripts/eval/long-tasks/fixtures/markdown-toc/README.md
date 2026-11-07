# markdown-toc

遍历 docs/ 下全部 .md 文件（按文件名升序），抽取每个文件的 "## " 标题，生成 docs/TOC.md：每行格式 `- [标题](文件名)`（只写文件名不含路径）。当前 src/index.js 只处理了 a.md，请改为遍历全部文件。
