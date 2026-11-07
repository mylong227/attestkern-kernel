// 任务：按级别拆分日志（当前只拆 ERROR——补全 WARN 到 out/warns.log）。
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const lines = readFileSync('data/app.log', 'utf8').split('\n').filter((l) => l.trim() !== '');

mkdirSync('out', { recursive: true });
writeFileSync('out/errors.log', lines.filter((l) => l.startsWith('ERROR ')).join('\n') + '\n');
// TODO: WARN 行写入 out/warns.log（保持顺序、结尾换行）
