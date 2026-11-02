/**
 * 公开 API 面门禁：统计 `src/index.ts` 的导出符号数（含 `export *` 展开），
 * 超过上限即失败。规划上限见 `docs/BOUNDARY.md`：≤60。
 *
 * 用法：
 *   node scripts/apiSurface.mjs            # 打印清单
 *   node scripts/apiSurface.mjs --check    # 超限退出码 1
 */
import ts from 'typescript';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_PUBLIC_SYMBOLS = 60;
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const configPath = join(root, 'tsconfig.json');
const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
if (configFile.error !== undefined) {
  throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
}
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const checker = program.getTypeChecker();
const entry = program.getSourceFile(join(root, 'src', 'index.ts'));
if (entry === undefined) throw new Error('src/index.ts not found');
const moduleSymbol = checker.getSymbolAtLocation(entry);
if (moduleSymbol === undefined) throw new Error('src/index.ts is not a module');

const exported = checker
  .getExportsOfModule(moduleSymbol)
  .map((symbol) => symbol.getName())
  .sort((a, b) => a.localeCompare(b));

console.log(`public symbols: ${exported.length}/${MAX_PUBLIC_SYMBOLS}`);
console.log(exported.map((name) => `  - ${name}`).join('\n'));

if (process.argv.includes('--check') && exported.length > MAX_PUBLIC_SYMBOLS) {
  console.error(
    `\n公开面超限：${exported.length} > ${MAX_PUBLIC_SYMBOLS}。` +
      '新增导出前先确认「谁会用」，并优先收进子路径而不是顶层。',
  );
  process.exit(1);
}
