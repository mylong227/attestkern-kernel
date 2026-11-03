/**
 * 公开 API 面门禁：统计 `src/index.ts` 的导出符号数（含 `export *` 展开、
 * 命名空间导出按成员展开），超过上限即失败；并做 **golden 快照比对**：
 *
 *  - `scripts/api-golden.json` 记录上一版公开符号全集；
 *  - 任何**删除/改名/新增**都使 `--check` 变红——把符号搬进/搬出公开面
 *    必须显式 `--update-golden`（并记 CHANGELOG），杜绝「顺手删一个公开符号」
 *    不可见的破坏（2026-11-04 M4.7，盘点 §4.4 结构性缺口）。
 *
 * 用法：
 *   node scripts/apiSurface.mjs                 # 打印清单
 *   node scripts/apiSurface.mjs --check         # 超限 / 快照漂移 → 退出码 1
 *   node scripts/apiSurface.mjs --update-golden # 显式接受当前清单为新快照
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_PUBLIC_SYMBOLS, ROOT, computePublicSymbols } from './publicSurface.mjs';

const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), 'api-golden.json');

const exported = computePublicSymbols();

console.log(`public symbols: ${exported.length}/${MAX_PUBLIC_SYMBOLS}`);
console.log(exported.map((name) => `  - ${name}`).join('\n'));

if (process.argv.includes('--update-golden')) {
  writeFileSync(GOLDEN, JSON.stringify({ symbols: exported }, null, 2) + '\n');
  console.log(`\ngolden 快照已更新：${GOLDEN}`);
  process.exit(0);
}

if (process.argv.includes('--check')) {
  if (exported.length > MAX_PUBLIC_SYMBOLS) {
    console.error(
      `\n公开面超限：${exported.length} > ${MAX_PUBLIC_SYMBOLS}。` +
        '新增导出前先确认「谁会用」，并优先收进子路径而不是顶层。',
    );
    process.exit(1);
  }
  if (existsSync(GOLDEN)) {
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')).symbols;
    const removed = golden.filter((s) => !exported.includes(s));
    const added = exported.filter((s) => !golden.includes(s));
    if (removed.length > 0 || added.length > 0) {
      console.error('\n公开面快照漂移（删除/改名/新增必须显式 --update-golden 并记 CHANGELOG）：');
      for (const s of removed) console.error(`  - 消失: ${s}`);
      for (const s of added) console.error(`  - 新增: ${s}`);
      process.exit(1);
    }
    console.log(`golden 快照一致（${String(exported.length)} 符号）`);
  }
}
