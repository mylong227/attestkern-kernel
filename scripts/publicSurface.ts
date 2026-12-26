/**
 * 公开面计数（供 `apiSurface.ts` 与 `planCheck.ts` 共用，避免两份实现漂移）。
 *
 * 语义：`src/index.ts` 经 `export *` 展开后的**真实符号数**（类型与值都算）。
 * 命名空间导出（`export * as X`）按**展开后的成员数**计（2026-11-04 加固，盘点绕过 #3）：
 * 旧实现只数符号名，`export * as Internal from './kernel/index.ts'` 携带 27 个符号却只占 1 格。
 */
import ts from 'typescript-legacy';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AttestError, ErrorCode } from '../src/contracts/errors/attestError.ts';
import { PublicSignatures, type EntrySignatures } from './publicSignatures.ts';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** 公开面上限（`docs/CONVERGENCE.md` 与 `docs/BOUNDARY.md` 的同一数字）。 */
export const MAX_PUBLIC_SYMBOLS = 60;

/**
 * 复用一次 TypeScript 解析，同时检查顶层符号和各模块的通配转发。
 */
export class PublicSurface {
  public static readonly ENTRY = 'src/index.ts';
  private readonly root: string;
  private readonly program: ts.Program;

  public constructor(root: string, system: ts.System = ts.sys) {
    this.root = root;
    const configFile = ts.readConfigFile(join(root, 'tsconfig.json'), system.readFile);
    if (configFile.error !== undefined) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
    }
    const parsed = ts.parseJsonConfigFileContent(configFile.config, system, root);
    this.program = ts.createProgram(parsed.fileNames, {
      ...parsed.options, noEmit: false, declaration: true, emitDeclarationOnly: true, removeComments: true,
    });
  }

  /** 只认真实导出声明。保留路径、类型、别名和重复项，不能用等量替换绕过冻结。 */
  public wildcards(): string[] {
    const entries: string[] = [];
    for (const source of this.program.getSourceFiles()) {
      const path = relative(this.root, source.fileName).split(sep).join('/');
      if (!path.startsWith('src/')) continue;
      for (const node of source.statements) {
        if (!ts.isExportDeclaration(node) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
        const clause = node.exportClause;
        if (clause && !ts.isNamespaceExport(clause)) continue;
        const kind = node.isTypeOnly ? ' type' : '';
        const alias = clause ? ` as ${clause.name.text}` : '';
        entries.push(`${path}${kind}${alias} -> ${node.moduleSpecifier.text}`);
      }
    }
    return entries.sort();
  }

  /** 符号上限和签名比较使用同一稳定入口。 */
  private entryExports(): readonly ts.Symbol[] {
    return this.exportsOf(PublicSurface.ENTRY);
  }

  private exportsOf(source: string): readonly ts.Symbol[] {
    const checker = this.program.getTypeChecker();
    const entry = this.program.getSourceFile(join(this.root, source));
    if (entry === undefined) throw new AttestError(ErrorCode.CONFIG_ERROR, `${source} not found`);
    const moduleSymbol = checker.getSymbolAtLocation(entry);
    if (moduleSymbol === undefined) throw new AttestError(ErrorCode.CONFIG_ERROR, `${source} is not a module`);
    return checker.getExportsOfModule(moduleSymbol);
  }

  /** 顶层入口签名（兼容既有调用方）。 */
  public signatures(): EntrySignatures {
    return this.signaturesOf(PublicSurface.ENTRY);
  }

  /**
   * 按 package.json 的显式 exports 映射收集全部公开入口的签名快照（顶层 + curated 子路径）。
   *
   * @returns 源码入口路径 → 导出与可达声明（按 package.json 声明顺序）。
   */
  public entrySignatures(): Readonly<Record<string, EntrySignatures>> {
    const result: Record<string, EntrySignatures> = {};
    const collector = new PublicSignatures(this.program, this.root);
    for (const source of this.entrySources()) {
      result[source] = collector.collect(this.exportsOf(source));
    }
    return result;
  }

  private signaturesOf(source: string): EntrySignatures {
    return new PublicSignatures(this.program, this.root).collect(this.exportsOf(source));
  }

  /** 读取显式 exports 目标并映射回 src 源码；含顶层，跳过 package.json 元数据。 */
  private entrySources(): string[] {
    const manifest: unknown = JSON.parse(readFileSync(join(this.root, 'package.json'), 'utf8'));
    if (typeof manifest !== 'object' || manifest === null) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'package.json 缺少对象形式的内容');
    }
    const exportsField = (manifest as { readonly exports?: unknown }).exports;
    if (typeof exportsField !== 'object' || exportsField === null || Array.isArray(exportsField)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'package.json 缺少 exports 映射');
    }
    const sources: string[] = [];
    for (const [key, value] of Object.entries(exportsField as Readonly<Record<string, unknown>>)) {
      if (key === './package.json') continue;
      let target: unknown;
      if (typeof value === 'string') {
        target = value;
      } else if (typeof value === 'object' && value !== null) {
        target = (value as { readonly default?: unknown }).default;
      }
      if (typeof target !== 'string' || !target.startsWith('./dist/') || !target.endsWith('.js')) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `公开入口 ${key} 缺少可映射的 dist 目标`);
      }
      const source = `src/${target.slice('./dist/'.length).replace(/\.js$/u, '.ts')}`;
      if (sources.includes(source)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `公开入口 ${key} 与其他导出共享源码 ${source}`);
      }
      sources.push(source);
    }
    if (sources.length === 0) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'package.json exports 没有显式公开入口');
    }
    return sources;
  }

  /** 顶层真实符号名，命名空间按成员展开。 */
  public symbols(): string[] {
    const checker = this.program.getTypeChecker();
    const names: string[] = [];
    const expanded = new Set<ts.Symbol>();
    const visit = (symbol: ts.Symbol) => {
      // NamespaceModule 且确由 `export * as` 声明 ⇒ 递归展开（防自环：见过的不再进）。
      const isNamespaceExport = symbol.declarations?.some((d: ts.Declaration) =>
        ts.isNamespaceExport(d),
      );
      if (isNamespaceExport) {
        // export * as 产生 alias symbol：先 resolve 到目标模块再枚举成员。
        const target = checker.getAliasedSymbol(symbol);
        if (expanded.has(target)) return;
        expanded.add(target);
        for (const inner of checker.getExportsOfModule(target)) visit(inner);
        return;
      }
      names.push(symbol.getName());
    };
    for (const symbol of this.entryExports()) visit(symbol);
    return [...new Set(names)].sort((a, b) => a.localeCompare(b));
  }
}
