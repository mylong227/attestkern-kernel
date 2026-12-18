/**
 * 公开面计数（供 `apiSurface.ts` 与 `planCheck.ts` 共用，避免两份实现漂移）。
 *
 * 语义：`src/index.ts` 经 `export *` 展开后的**真实符号数**（类型与值都算）。
 * 命名空间导出（`export * as X`）按**展开后的成员数**计（2026-11-04 加固，盘点绕过 #3）：
 * 旧实现只数符号名，`export * as Internal from './kernel/index.ts'` 携带 27 个符号却只占 1 格。
 */
import ts from 'typescript-legacy';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** 公开面上限（`docs/CONVERGENCE.md` 与 `docs/BOUNDARY.md` 的同一数字）。 */
export const MAX_PUBLIC_SYMBOLS = 60;

/**
 * @param {string} [root=ROOT] 项目根（变异判据用临时项目调用；缺省本仓）。
 * @returns {string[]} 排序后的公开符号名（命名空间导出已展开为成员名）。
 */
export const computePublicSymbols = (root = ROOT) => {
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
  const names: string[] = [];
  const visit = (symbol: ts.Symbol) => {
    // NamespaceModule 且确由 `export * as` 声明 ⇒ 递归展开（防自环：见过的不再进）。
    const isNamespaceExport = symbol.declarations?.some((d: ts.Declaration) =>
      ts.isNamespaceExport(d),
    );
    if (isNamespaceExport) {
      // export * as 产生 alias symbol：先 resolve 到目标模块再枚举成员。
      const target = checker.getAliasedSymbol(symbol);
      for (const inner of checker.getExportsOfModule(target)) visit(inner);
      return;
    }
    names.push(symbol.getName());
  };
  for (const symbol of checker.getExportsOfModule(moduleSymbol)) visit(symbol);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}
