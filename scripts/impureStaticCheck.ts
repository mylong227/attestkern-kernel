#!/usr/bin/env node
/**
 * 不纯静态服务机检（方案 §9.4 步骤5 / §10.2 fitness #3）。
 *
 * 目的：把「静态类直接 import Node I/O / 持有可变静态字段」变成红灯，除非在
 * `defaults/impure-static-allowlist.json` 登记理由与 owner。门禁防的是**新增未登记的**
 * 隐藏 I/O 静态服务与隐藏可变状态，不是凑类数——纯静态/math 类不误报，也不设清零目标。
 *
 * ## 判定口径（与取证脚本 architectureAudit.mjs 同源）
 *
 * - 静态类：`staticMethods>0 && instanceMethods===0 && instanceProps===0`；
 *   静态箭头函数属性计入方法（防「改写成箭头属性绕过」）。
 * - 直接 I/O：文件有非 `import type` 的 `node:(fs|fs/promises|net|http|https|http2|
 *   child_process|worker_threads|dgram|tls)` 导入。
 * - 可变静态字段：`static` 属性声明且非 `readonly`，且 initializer **不是**箭头函数/
 *   函数表达式（后者是静态箭头函数方法，不是状态，必须排除）。
 * - env 单入口由 `boundary:check` 规则 8 覆盖，不在此重复造门禁。
 *
 * ## 允许清单
 *
 * 前缀目录（`ioPrefixes`）+ 精确文件（`ioFiles`）+ 精确字段（`mutableFields`）混合；
 * 每条必须写非空 reason 与 owner，空理由/未知条目一律红，杜绝静默放行。
 *
 * 用法：`npm run impure:static:check`（并入 `verify:surface`）。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-legacy';

/** 直接 Node I/O 的模块说明符。 */
const IO_SPEC = /^node:(fs|fs\/promises|net|http|https|http2|child_process|worker_threads|dgram|tls)(\/|$)/;

/** 静态类直接 I/O 的候选站点。 */
interface IoClassSite {
  readonly file: string;
  readonly className: string;
  readonly line: number;
}

/** 真可变静态字段的候选站点。 */
interface MutableFieldSite {
  readonly file: string;
  readonly className: string;
  readonly field: string;
  readonly line: number;
}

/** 允许清单的前缀/精确文件条目。 */
interface PathAllowEntry {
  readonly path: string;
  readonly reason: string;
  readonly owner: string;
}

/** 允许清单的精确字段条目。 */
interface FieldAllowEntry {
  readonly file: string;
  readonly class: string;
  readonly field: string;
  readonly reason: string;
  readonly owner: string;
}

/** 允许清单形状。 */
interface ImpureAllowlist {
  readonly ioPrefixes: readonly PathAllowEntry[];
  readonly ioFiles: readonly PathAllowEntry[];
  readonly mutableFields: readonly FieldAllowEntry[];
}

/** 机检结果。 */
interface ImpureStaticResult {
  readonly ok: boolean;
  readonly unknownIoClasses: readonly string[];
  readonly unknownMutableFields: readonly string[];
  readonly malformedEntries: readonly string[];
  readonly staleEntries: readonly string[];
  readonly checkedIoClasses: number;
  readonly checkedMutableFields: number;
}

/** AST 扫描得到的全部候选。 */
interface ScanResult {
  readonly ioClasses: readonly IoClassSite[];
  readonly mutableFields: readonly MutableFieldSite[];
}

export class ImpureStaticCheck {
  public static readonly ALLOWLIST_PATH = 'defaults/impure-static-allowlist.json';
  public static readonly SRC_DIR = 'src';

  private constructor() {}

  /**
   * 递归收集 `.ts` 源文件的相对路径（POSIX，排除 `.d.ts`）。
   * @param root 仓库根绝对路径。
   * @returns 相对路径列表。
   */
  private static sourceFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (current: string): void => {
      for (const name of readdirSync(current)) {
        const full = join(current, name);
        if (statSync(full).isDirectory()) {
          walk(full);
        } else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) {
          out.push(relative(root, full).replace(/\\/g, '/'));
        }
      }
    };
    walk(join(resolve(root), ImpureStaticCheck.SRC_DIR));
    return out;
  }

  /**
   * 判断某 import/export 声明是否纯类型（不计入运行时 I/O 依赖）。
   * @param stmt 顶层声明。
   * @returns 纯类型导入为 true。
   */
  private static isTypeOnly(stmt: ts.Statement): boolean {
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (clause?.isTypeOnly === true) return true;
      const bindings = clause?.namedBindings;
      return (
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly === true)
      );
    }
    if (ts.isExportDeclaration(stmt)) return stmt.isTypeOnly === true;
    return false;
  }

  /**
   * 初始化器是否为函数体（箭头函数/函数表达式）——是则属方法，不是可变状态。
   * @param member 属性声明。
   * @returns 函数初始化为 true。
   */
  private static isFunctionInitializer(member: ts.PropertyDeclaration): boolean {
    const init = member.initializer;
    return init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
  }

  /**
   * 单次扫描全部源码，抽取两类候选。
   * @param root 仓库根绝对路径。
   * @returns I/O 静态类与可变静态字段候选。
   */
  public static collect(root: string): ScanResult {
    const abs = resolve(root);
    const ioClasses: IoClassSite[] = [];
    const mutableFields: MutableFieldSite[] = [];
    for (const rel of ImpureStaticCheck.sourceFiles(abs)) {
      const source = ts.createSourceFile(join(abs, rel), readFileSync(join(abs, rel), 'utf8'), ts.ScriptTarget.Latest, true);
      const ioSpecs: string[] = [];
      for (const stmt of source.statements) {
        if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
        if (ImpureStaticCheck.isTypeOnly(stmt)) continue;
        const spec = stmt.moduleSpecifier;
        if (spec !== undefined && ts.isStringLiteral(spec) && IO_SPEC.test(spec.text)) ioSpecs.push(spec.text);
      }
      const visit = (node: ts.Node): void => {
        if (ts.isClassDeclaration(node) && node.name !== undefined) {
          const members = node.members;
          const callables = members.filter(
            (m) =>
              ts.isMethodDeclaration(m) ||
              (ts.isPropertyDeclaration(m) && ImpureStaticCheck.isFunctionInitializer(m)),
          );
          const props = members.filter((m): m is ts.PropertyDeclaration => ts.isPropertyDeclaration(m));
          const staticCallables = callables.filter((m) => ImpureStaticCheck.hasStatic(m));
          const instanceCallables = callables.filter((m) => !ImpureStaticCheck.hasStatic(m));
          const instanceProps = props.filter((m) => !ImpureStaticCheck.hasStatic(m));
          const staticOnly =
            staticCallables.length > 0 && instanceCallables.length === 0 && instanceProps.length === 0;
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          if (staticOnly && ioSpecs.length > 0) {
            ioClasses.push({ file: rel, className: node.name.text, line });
          }
          for (const prop of props) {
            if (!ImpureStaticCheck.hasStatic(prop)) continue;
            if (ImpureStaticCheck.hasReadonly(prop)) continue;
            if (ImpureStaticCheck.isFunctionInitializer(prop)) continue;
            mutableFields.push({
              file: rel,
              className: node.name.text,
              field: prop.name.getText(source),
              line: source.getLineAndCharacterOfPosition(prop.getStart(source)).line + 1,
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    return {
      ioClasses: ioClasses.sort((l, r) => l.file.localeCompare(r.file)),
      mutableFields: mutableFields.sort((l, r) => l.file.localeCompare(r.file) || l.field.localeCompare(r.field)),
    };
  }

  /**
   * 节点是否带 `static` 修饰符。
   * @param node 类成员。
   * @returns 带 static 为 true。
   */
  private static hasStatic(node: ts.Node): boolean {
    if (!ts.canHaveModifiers(node)) return false;
    return (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
  }

  /**
   * 节点是否带 `readonly` 修饰符。
   * @param node 类成员。
   * @returns 带 readonly 为 true。
   */
  private static hasReadonly(node: ts.Node): boolean {
    if (!ts.canHaveModifiers(node)) return false;
    return (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword);
  }

  /**
   * 读取并校验允许清单形状：每条必须有非空 reason/owner，否则记为畸形条目。
   * @param root 仓库根绝对路径。
   * @returns 允许清单与畸形条目理由。
   */
  public static loadAllowlist(root: string): { allowlist: ImpureAllowlist; malformed: string[] } {
    const path = join(resolve(root), ImpureStaticCheck.ALLOWLIST_PATH);
    if (!existsSync(path)) {
      throw new Error(`缺少 ${ImpureStaticCheck.ALLOWLIST_PATH}（防新增门禁的单一来源，不允许静默关闭）`);
    }
    const raw = JSON.parse(readFileSync(path, 'utf8')) as ImpureAllowlist;
    const malformed: string[] = [];
    const checkEntry = (entry: PathAllowEntry | FieldAllowEntry, label: string): void => {
      if (typeof entry.reason !== 'string' || entry.reason.trim() === '') malformed.push(`${label}: 空 reason`);
      if (typeof entry.owner !== 'string' || entry.owner.trim() === '') malformed.push(`${label}: 空 owner`);
    };
    for (const entry of raw.ioPrefixes ?? []) checkEntry(entry, `ioPrefix[${entry.path}]`);
    for (const entry of raw.ioFiles ?? []) checkEntry(entry, `ioFile[${entry.path}]`);
    for (const entry of raw.mutableFields ?? []) {
      checkEntry(entry, `mutable[${entry.file}#${entry.class}.${entry.field}]`);
    }
    return { allowlist: raw, malformed };
  }

  /**
   * 判断 I/O 静态类是否在允许清单（前缀或精确文件）。
   * @param site 候选站点。
   * @param allowlist 允许清单。
   * @returns 已登记为 true。
   */
  private static ioAllowed(site: IoClassSite, allowlist: ImpureAllowlist): boolean {
    return (
      allowlist.ioPrefixes.some((entry) => site.file.startsWith(entry.path)) ||
      allowlist.ioFiles.some((entry) => entry.path === site.file)
    );
  }

  /**
   * 判断可变静态字段是否在允许清单（精确 file+class+field）。
   * @param site 候选站点。
   * @param allowlist 允许清单。
   * @returns 已登记为 true。
   */
  private static fieldAllowed(site: MutableFieldSite, allowlist: ImpureAllowlist): boolean {
    return allowlist.mutableFields.some(
      (entry) => entry.file === site.file && entry.class === site.className && entry.field === site.field,
    );
  }

  /**
   * 执行机检：每个候选必须在允许清单登记，清单每条必须有理由与 owner。
   * @param root 仓库根绝对路径。
   * @returns 机检结果。
   */
  public static check(root: string): ImpureStaticResult {
    const { allowlist, malformed } = ImpureStaticCheck.loadAllowlist(root);
    const scan = ImpureStaticCheck.collect(root);
    const unknownIoClasses: string[] = [];
    const unknownMutableFields: string[] = [];
    for (const site of scan.ioClasses) {
      if (!ImpureStaticCheck.ioAllowed(site, allowlist)) {
        unknownIoClasses.push(`${site.file}:${site.line} ${site.className}（未登记的 I/O 静态类）`);
      }
    }
    for (const site of scan.mutableFields) {
      if (!ImpureStaticCheck.fieldAllowed(site, allowlist)) {
        unknownMutableFields.push(
          `${site.file}:${site.line} ${site.className}.${site.field}（未登记的可变静态字段）`,
        );
      }
    }
    // 过时条目提示（不算红）：清单留着但代码已无对应候选，提示 owner 清理，落实「只减不增」。
    const staleEntries: string[] = [];
    for (const entry of allowlist.ioFiles) {
      if (!scan.ioClasses.some((site) => site.file === entry.path)) staleEntries.push(`ioFile[${entry.path}]`);
    }
    for (const entry of allowlist.mutableFields) {
      if (!scan.mutableFields.some((site) => site.file === entry.file && site.className === entry.class && site.field === entry.field)) {
        staleEntries.push(`mutable[${entry.file}#${entry.class}.${entry.field}]`);
      }
    }
    const ok =
      malformed.length === 0 && unknownIoClasses.length === 0 && unknownMutableFields.length === 0;
    return {
      ok,
      unknownIoClasses,
      unknownMutableFields,
      malformedEntries: malformed,
      staleEntries,
      checkedIoClasses: scan.ioClasses.length,
      checkedMutableFields: scan.mutableFields.length,
    };
  }

  /**
   * CLI 入口。
   * @param _argv 参数（保留扩展位）。
   * @returns 进程退出码。
   */
  public static run(_argv: readonly string[]): number {
    try {
      const result = ImpureStaticCheck.check(process.cwd());
      if (result.ok) {
        const stale =
          result.staleEntries.length === 0
            ? ''
            : `（过时条目 ${String(result.staleEntries.length)} 项，建议清理：${result.staleEntries.join(' / ')}）`;
        console.log(
          `[impure:static] OK —— ${String(result.checkedIoClasses)} 个直接 I/O 静态类、` +
            `${String(result.checkedMutableFields)} 个可变静态字段均已登记${stale}`,
        );
        return 0;
      }
      const parts: string[] = [];
      if (result.malformedEntries.length > 0) parts.push(`清单畸形 ${String(result.malformedEntries.length)} 项：${result.malformedEntries.join(' / ')}`);
      if (result.unknownIoClasses.length > 0) parts.push(`未登记 I/O 静态类 ${String(result.unknownIoClasses.length)} 项：${result.unknownIoClasses.join(' / ')}`);
      if (result.unknownMutableFields.length > 0) parts.push(`未登记可变静态字段 ${String(result.unknownMutableFields.length)} 项：${result.unknownMutableFields.join(' / ')}`);
      console.error(
        `[impure:static] 失败 —— ${parts.join('；')}（在 ${ImpureStaticCheck.ALLOWLIST_PATH} 登记理由+owner，或按 §5.2 实例化）`,
      );
      return 1;
    } catch (error) {
      console.error(`[impure:static] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }

  /**
   * 是否由 node 直接执行。
   * @returns 直接执行时为 true。
   */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ImpureStaticCheck.isMain()) {
  process.exit(ImpureStaticCheck.run(process.argv.slice(2)));
}
