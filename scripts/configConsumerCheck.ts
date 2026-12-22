#!/usr/bin/env node
/**
 * 配置键 consumer 机检（方案 §9.3 步骤 7 最后一项）。
 *
 * 目的：让「配置单一来源」迁移可证伪——每个已迁 slice 字段（schema 字段 + fileKeys）
 * 必须在定义文件之外至少有一个真实读取点（属性访问 / 元素访问）。迁进 slice 却无人消费
 * 的字段是「半接线」：schema 声明了、文档生成了、却没有运行时行为，正是本仓反复出现的
 * 「声明未接线」事故的同型形态。本门禁把它变成红灯。
 *
 * ## 判定口径
 *
 * - 真相源：`src/kernel/config/slices/*Slice.ts` 的 `z.strictObject({...})` 字段与
 *   `new ConfigSlice(..., fileKeys)` 第五参数，复用 `configDocTable` 的同一套 AST 提取规则。
 * - 消费证据：字段在任意 `.ts` 中以属性访问 `.field` 或元素访问 `['field']` / `["field"]`
 *   被读取，且不在定义文件（`*Slice.ts` / `*Config.ts`）内。投影（`*Projection.ts`）、
 *   校验（`configSliceFieldGuard`）、装配器、适配器里的读取都算消费——它们证明字段被系统
 *   真正接线，而不只是声明。
 * - 白名单：静态确无读取点但确属动态消费的字段，必须在 {@link ConfigConsumerCheck.WAIVERS}
 *   登记理由（`field -> reason`）。空理由或遗漏一律红灯，杜绝「静默忽略」。
 *
 * 不追「每个字段读取点 ≥N」，只证「≥1」——门禁防的是孤儿字段，不是凑体量。
 *
 * 用法：`npm run config:consumer:check`（并入 `verify:surface`）。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-legacy';
import { ConfigOwnershipCheck } from './configOwnershipCheck.ts';

/** 一个已迁 slice 字段的来源信息。 */
interface SliceFieldSite {
  readonly slice: string;
  readonly field: string;
  readonly defineFile: string;
}

/** 机检结果。 */
interface ConsumerCheckResult {
  readonly ok: boolean;
  readonly orphanFields: readonly string[];
  readonly waivedFields: readonly string[];
  readonly checkedFields: number;
  readonly environmentNames: ReadonlySet<string>;
}

export class ConfigConsumerCheck {
  public static readonly SLICE_DIR = 'src/kernel/config/slices';
  public static readonly SRC_DIR = 'src';

  /**
   * 静态确无读取点、但确属动态消费的字段白名单：`field -> 理由`。
   *
   * 当前为空——已迁字段全部有源码内消费点。新增条目必须写明为何静态不可见
   * （如运行时反射、外部消费者、协议字段），并经评审；禁止空理由。
   */
  public static readonly WAIVERS: Readonly<Record<string, string>> = {};

  /**
   * 提取所有已迁 slice 的字段（schema 字段 + fileKeys）及其定义文件。
   * @param root 仓库根。
   * @returns 字段站点列表（按 slice/字段排序）。
   */
  public static collectSliceFields(root: string): readonly SliceFieldSite[] {
    const dir = join(resolve(root), ConfigConsumerCheck.SLICE_DIR);
    if (!existsSync(dir)) return [];
    const sites: SliceFieldSite[] = [];
    const files = readdirSync(dir).filter((name) => name.endsWith('Slice.ts')).sort();
    for (const name of files) {
      const file = join(dir, name);
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      let sliceId = '';
      const fields = new Set<string>();
      const visit = (node: ts.Node): void => {
        if (ts.isNewExpression(node) && node.expression.getText(source) === 'ConfigSlice') {
          const args = node.arguments ?? [];
          if (args[0] !== undefined && ts.isStringLiteral(args[0])) sliceId = args[0].text;
          const keysArg = args[4];
          if (keysArg !== undefined && ts.isArrayLiteralExpression(keysArg)) {
            for (const element of keysArg.elements) {
              if (ts.isStringLiteral(element)) fields.add(element.text);
            }
          }
        }
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'strictObject'
        ) {
          const arg = node.arguments[0];
          if (arg !== undefined && ts.isObjectLiteralExpression(arg)) {
            for (const prop of arg.properties) {
              if (!ts.isPropertyAssignment(prop)) continue;
              fields.add(prop.name.getText(source).replace(/^['"]|['"]$/g, ''));
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (sliceId === '') continue;
      const defineFile = relative(resolve(root), file).replace(/\\/g, '/');
      for (const field of fields) sites.push({ slice: sliceId, field, defineFile });
    }
    return sites.sort((l, r) => l.slice.localeCompare(r.slice) || l.field.localeCompare(r.field));
  }

  /**
   * 判断某文件是否为「定义文件」（slice 的 schema / 类型声明层，不算消费证据）。
   * @param rel 相对仓库根的 POSIX 路径。
   * @returns 定义文件为 true。
   */
  private static isDefinitionFile(rel: string): boolean {
    const prefix = ConfigConsumerCheck.SLICE_DIR + '/';
    if (!rel.startsWith(prefix)) return false;
    const base = rel.slice(prefix.length);
    return base.endsWith('Slice.ts') || base.endsWith('Config.ts');
  }

  /**
   * 递归收集目录下所有 `.ts` 文件的相对路径（POSIX）。
   * @param dir 目录绝对路径。
   * @param root 仓库根绝对路径。
   * @returns 相对路径列表。
   */
  private static sourceFiles(dir: string, root: string): string[] {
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
    walk(dir);
    return out;
  }

  /**
   * 单次遍历源码，构建「字段名 -> 读取它的非定义文件集合」索引。
   *
   * 一次 parse 全部源码（而非每字段重扫），把 O(字段数 × 文件数) 降为 O(文件数)。
   * 定义文件（`*Slice.ts` / `*Config.ts`）的读取不计入——否则 schema 声明会自证清白。
   * @param root 仓库根。
   * @param files 预扫描的源码文件列表。
   * @param wanted 关注的字段名集合（只记录这些，省内存）。
   * @returns 字段 -> 消费文件集合。
   */
  private static buildConsumerIndex(
    root: string,
    files: readonly string[],
    wanted: ReadonlySet<string>,
  ) {
    const index = new Map<string, Set<string>>();
    const environmentNames = new Set<string>();
    for (const rel of files) {
      const definition = ConfigConsumerCheck.isDefinitionFile(rel);
      const source = ts.createSourceFile(
        join(root, rel),
        readFileSync(join(root, rel), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node): void => {
        let field: string | undefined;
        if (ts.isPropertyAccessExpression(node)) {
          field = node.name.text;
        } else if (
          ts.isElementAccessExpression(node) &&
          node.argumentExpression !== undefined &&
          ts.isStringLiteralLike(node.argumentExpression)
        ) {
          field = node.argumentExpression.text;
        }
        const name = ts.isStringLiteralLike(node) ? node.text : field;
        if (name && /^ATTESTKERN_[A-Z0-9_]*[A-Z0-9]$/u.test(name)) environmentNames.add(name);
        if (!definition && field !== undefined && wanted.has(field)) {
          let readers = index.get(field);
          if (readers === undefined) {
            readers = new Set<string>();
            index.set(field, readers);
          }
          readers.add(rel);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    return { index, environmentNames };
  }

  /**
   * 执行机检：每个已迁 slice 字段必须在定义文件外有消费点，或在白名单登记理由。
   * @param root 仓库根。
   * @returns 机检结果。
   */
  public static check(root: string): ConsumerCheckResult {
    const abs = resolve(root);
    const sites = ConfigConsumerCheck.collectSliceFields(abs);
    const wanted = new Set(sites.map((s) => s.field));
    const files = ConfigConsumerCheck.sourceFiles(join(abs, ConfigConsumerCheck.SRC_DIR), abs);
    const { index: consumerIndex, environmentNames } = ConfigConsumerCheck.buildConsumerIndex(abs, files, wanted);
    const orphanFields: string[] = [];
    const waivedFields: string[] = [];
    for (const site of sites) {
      if ((consumerIndex.get(site.field)?.size ?? 0) > 0) continue;
      const reason = ConfigConsumerCheck.WAIVERS[site.field];
      if (reason !== undefined && reason.trim() !== '') {
        waivedFields.push(site.field);
      } else {
        orphanFields.push(`${site.slice}.${site.field}`);
      }
    }
    const uniqueOrphans = [...new Set(orphanFields)].sort();
    const uniqueWaived = [...new Set(waivedFields)].sort();
    return {
      ok: uniqueOrphans.length === 0,
      orphanFields: uniqueOrphans,
      waivedFields: uniqueWaived,
      checkedFields: wanted.size,
      environmentNames,
    };
  }

  /**
   * CLI 入口。
   * @param argv 参数（`--check` 只校验不输出详情）。
   * @returns 进程退出码。
   */
  public static run(argv: readonly string[]): number {
    const checkOnly = argv.includes('--check');
    const root = resolve(process.argv[1] === undefined ? '.' : join(process.argv[1], '..', '..'));
    try {
      const result = ConfigConsumerCheck.check(root);
      const issues = new ConfigOwnershipCheck(root).check(undefined, result.environmentNames);
      if (issues.length > 0) {
        console.error('[config:consumer] 配置清单不一致 ' + issues.join(' / '));
        return 1;
      }
      if (result.ok) {
        const waived =
          result.waivedFields.length === 0
            ? ''
            : `（白名单 ${String(result.waivedFields.length)} 项：${result.waivedFields.join(' / ')}）`;
        console.log(
          `[config:consumer] OK —— ${String(result.checkedFields)} 个已迁 slice 字段均有 consumer，配置归属表已核对${waived}`,
        );
        return 0;
      }
      console.error(
        `[config:consumer] 失败 —— ${String(result.orphanFields.length)} 个已迁 slice 字段无消费点：` +
          result.orphanFields.join(' / ') +
          '（补上真实消费者，或在 ConfigConsumerCheck.WAIVERS 登记理由）',
      );
      return 1;
    } catch (error) {
      console.error(`[config:consumer] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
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

if (ConfigConsumerCheck.isMain()) {
  process.exit(ConfigConsumerCheck.run(process.argv.slice(2)));
}
