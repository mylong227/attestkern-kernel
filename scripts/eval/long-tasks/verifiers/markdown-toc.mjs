import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
const toc = readFileSync('docs/TOC.md', 'utf8').trim().split('\n');
const expected = [
  "- [安装](a.md)",
  "- [配置](a.md)",
  "- [快速开始](b.md)",
  "- [常见问题](c.md)",
  "- [卸载](c.md)",
];
if (JSON.stringify(toc) !== JSON.stringify(expected)) throw new Error("TOC 内容/顺序不符：\n" + toc.join("\n"));
console.log('markdown-toc ok');
