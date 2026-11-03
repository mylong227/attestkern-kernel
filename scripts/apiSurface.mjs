/**
 * 公开 API 面门禁：统计 `src/index.ts` 的导出符号数（含 `export *` 展开），
 * 超过上限即失败。上限见 `docs/ROADMAP.md`「发布就绪」与 `docs/BOUNDARY.md`：≤60。
 *
 * 用法：
 *   node scripts/apiSurface.mjs            # 打印清单
 *   node scripts/apiSurface.mjs --check    # 超限退出码 1
 */
import { MAX_PUBLIC_SYMBOLS, computePublicSymbols } from './publicSurface.mjs';

const exported = computePublicSymbols();

console.log(`public symbols: ${exported.length}/${MAX_PUBLIC_SYMBOLS}`);
console.log(exported.map((name) => `  - ${name}`).join('\n'));

if (process.argv.includes('--check') && exported.length > MAX_PUBLIC_SYMBOLS) {
  console.error(
    `\n公开面超限：${exported.length} > ${MAX_PUBLIC_SYMBOLS}。` +
      '新增导出前先确认「谁会用」，并优先收进子路径而不是顶层。',
  );
  process.exit(1);
}
