/**
 * 公开面计数（供 `apiSurface.mjs` 与 `planCheck.mjs` 共用，避免两份实现漂移）。
 *
 * 语义：`src/index.ts` 经 `export *` 展开后的**真实符号数**（类型与值都算）。
 */
import ts from 'typescript';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** 公开面上限（`docs/ROADMAP.md` 与 `docs/BOUNDARY.md` 的同一数字）。 */
export const MAX_PUBLIC_SYMBOLS = 60;

/** @returns {string[]} 排序后的公开符号名。 */
export function computePublicSymbols() {
  const configPath = join(ROOT, 'tsconfig.json');
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
  }
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const checker = program.getTypeChecker();
  const entry = program.getSourceFile(join(ROOT, 'src', 'index.ts'));
  if (entry === undefined) throw new Error('src/index.ts not found');
  const moduleSymbol = checker.getSymbolAtLocation(entry);
  if (moduleSymbol === undefined) throw new Error('src/index.ts is not a module');
  return checker
    .getExportsOfModule(moduleSymbol)
    .map((symbol) => symbol.getName())
    .sort((a, b) => a.localeCompare(b));
}
