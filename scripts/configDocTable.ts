#!/usr/bin/env node
/**
 * 从配置面 AST 生成 API.md 的配置表；`--check` 同时校验各段与配置面一致。
 *
 * 三段的分工（前两段与 `drift:check` 的 `config.fields` 同口径）：
 *  - 用户可写段：`AttestConfig` 自身声明的字段（宿主注入，文件仅支持 FileConfig 白名单）。
 *  - 解析后段：`ResolvedConfig` 自身声明的派生字段（仅 `ConfigFactory.build` 之后存在，不可写）。
 *  - 切片段：已迁移 slice 的 zod schema 字段（schema 的影子，与前两段重叠不重复计数）。
 * 前两段字段数之和即 `config.fields`，防止「只登记用户面」或「只登记派生面」的半张表漂移；
 * 切片段不计入该口径，用于证明「文档是 schema 的影子」（步骤 7）。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-legacy';

/** 一个字段的展示行。 */
interface ConfigFieldRow {
  readonly name: string;
  readonly optional: boolean;
  readonly type: string;
}

/** 一段表的源与语义（标题文案从这里派生，保证两段各有诚实说明）。 */
interface ConfigTableSection {
  readonly source: string;
  readonly interfaceName: string;
  readonly label: string;
  readonly semantics: string;
}

/** 一个已迁移配置切片的一行（从 zod schema AST 提取，作为 schema 的影子）。 */
interface SliceFieldRow {
  readonly slice: string;
  readonly owner: string;
  readonly field: string;
  readonly type: string;
  readonly constraint: string;
  readonly default: string;
  readonly fileKeys: string;
}

/** 生成表的段标识（`extractFields` 的入参；避免调用方拼源文件路径）。 */
type ConfigTableWhich = 'public' | 'resolved';

export class ConfigDocTable {
  public static readonly CONFIG_SOURCE = 'src/contracts/ports/config/attestConfig.ts';
  public static readonly RESOLVED_SOURCE = 'src/contracts/ports/config/resolvedConfig.ts';
  public static readonly DOC_PATH = 'docs/API.md';
  /** 已迁移切片源码目录（第三段「切片配置表」的真相源）。 */
  public static readonly SLICE_DIR = 'src/kernel/config/slices';
  public static readonly BEGIN_MARK = '<!-- config-table:begin（scripts/configDocTable.ts 生成，勿手改；漂移跑 npm run docs:config:check） -->';
  public static readonly END_MARK = '<!-- config-table:end -->';

  /** 用户可写配置面：`AttestConfig` 自身声明的字段。 */
  private static readonly PUBLIC_SECTION: ConfigTableSection = {
    source: ConfigDocTable.CONFIG_SOURCE,
    interfaceName: 'AttestConfig',
    label: '用户可写 `AttestConfig` 顶层字段',
    semantics: '宿主通过 `AttestKernel.create({ config })` 注入。文件 `attestkern.json` 仅支持 `FileConfig` 白名单，不接受运行时端口',
  };

  /** 解析后配置面：`ResolvedConfig` 自身声明的派生字段（`extends RequiredConfig` 收紧的字段仍属上表）。 */
  private static readonly RESOLVED_SECTION: ConfigTableSection = {
    source: ConfigDocTable.RESOLVED_SOURCE,
    interfaceName: 'ResolvedConfig',
    label: '`ResolvedConfig` 派生字段',
    semantics: '仅组合根解析后存在、用户不可写；由 `ConfigFactory.build` 填充的端口/切片不是配置项，`extends RequiredConfig` 收紧的 `AttestConfig` 字段仍在上表，不重复计数',
  };

  private constructor() {}

  /**
   * 提取某一段的接口顶层字段。
   * @param root 项目根。
   * @param which 段标识（`public` = AttestConfig / `resolved` = ResolvedConfig）。
   * @returns 字段行（按名称字母序，保证 diff 稳定）。
   */
  public static extractFields(
    root: string,
    which: ConfigTableWhich = 'public',
  ): readonly ConfigFieldRow[] {
    const section = ConfigDocTable.sectionOfWhich(which);
    const file = join(resolve(root), section.source);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const rows: ConfigFieldRow[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === section.interfaceName) {
        for (const member of node.members) {
          if (ts.isPropertySignature(member) && member.name !== undefined) {
            const rawType = member.type?.getText(source) ?? '';
            rows.push({
              name: member.name.getText(source),
              optional: member.questionToken !== undefined,
              type: rawType.split('\n').map((line) => line.trim()).join(' ').replace(/\s+/g, ' '),
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (rows.length === 0) {
      throw new Error(`未在 ${section.source} 中找到 ${section.interfaceName} 顶层字段`);
    }
    return rows.sort((left, right) => left.name.localeCompare(right.name));
  }

  /**
   * 把 zod 链式调用（如 `z.number().int().min(1)`）展开为「基类型 + 约束片段」。
   * 只取方法名与首个字面量参数，丢弃中文消息与默认表达式细节，保证文档行短且稳定。
   * @param expr 字段初始化的 AST 节点。
   * @param source 源文件内容（取文本用）。
   * @returns 基类型（如 `number` / `boolean` / `enum`）与约束片段数组。
   */
  private static unwrapZodCall(
    expr: ts.Expression,
    source: ts.SourceFile,
  ): { readonly base: string; readonly constraints: readonly string[] } {
    const constraints: string[] = [];
    let cursor: ts.Expression = expr;
    while (ts.isCallExpression(cursor)) {
      const target = cursor.expression;
      if (!ts.isPropertyAccessExpression(target)) break;
      const method = target.name.text;
      const baseCall = target.expression;
      // `z.xxx()` 是链尾：z 是标识符，方法名即基类型。
      if (ts.isIdentifier(baseCall) && baseCall.text === 'z') {
        return { base: method, constraints: constraints.reverse() };
      }
      // `default` 由 zodDefaultOf 单独呈现，`optional` 是空操作，二者都不进约束列。
      if (method !== 'default' && method !== 'optional') {
        // 中间约束：只保留方法名 + 首个字面量参数（数字/字符串短字面量）。
        const first = cursor.arguments[0];
        const arg = first === undefined
          ? ''
          : ts.isNumericLiteral(first) || ts.isStringLiteral(first)
            ? `=${first.text}`
            : '';
        constraints.push(`${method}${arg}`);
      }
      cursor = baseCall;
    }
    // 引用型 schema（如 `costBudgetOnExceedSchema`）：基类型取引用名，表示枚举等需查源码。
    const base = ts.isIdentifier(cursor) ? cursor.text : cursor.getText(source).replace(/\s+/g, ' ');
    return { base, constraints: constraints.reverse() };
  }

  /**
   * 从 zod schema 提取默认表达式文本（`DEFAULT_X` / 字面量 / 无默认）。
   * @param expr 字段初始化节点。
   * @param source 源文件。
   * @returns 默认文本，无 `.default()` 时为空串。
   */
  private static zodDefaultOf(expr: ts.Expression, source: ts.SourceFile): string {
    let cursor: ts.Expression = expr;
    while (ts.isCallExpression(cursor)) {
      const target = cursor.expression;
      if (!ts.isPropertyAccessExpression(target)) break;
      if (target.name.text === 'default') {
        const arg = cursor.arguments[0];
        return arg === undefined ? '' : arg.getText(source).replace(/\s+/g, ' ');
      }
      cursor = target.expression;
    }
    return '';
  }

  /**
   * 提取所有已迁移切片的配置行（第三段真相源：slice 源文件的 zod schema AST）。
   * @param root 项目根。
   * @returns 切片字段行（按 slice id + 字段名排序，保证 diff 稳定）；目录缺失时为空。
   */
  public static extractSliceRows(root: string): readonly SliceFieldRow[] {
    const dir = join(resolve(root), ConfigDocTable.SLICE_DIR);
    if (!existsSync(dir)) return [];
    const rows: SliceFieldRow[] = [];
    const files = readdirSync(dir).filter((name) => name.endsWith('Slice.ts')).sort();
    for (const name of files) {
      const file = join(dir, name);
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      let sliceId = '';
      let owner = '';
      let fileKeys = '';
      const fields: Array<{ field: string; type: string; constraint: string; default: string }> = [];
      const visit = (node: ts.Node): void => {
        // 切片元数据：new ConfigSlice('id', 'owner', schema, envKeys, fileKeys)。
        if (ts.isNewExpression(node) && node.expression.getText(source) === 'ConfigSlice') {
          const args = node.arguments ?? [];
          sliceId = args[0] === undefined ? '' : (args[0] as ts.StringLiteral).text;
          owner = args[1] === undefined ? '' : (args[1] as ts.StringLiteral).text;
          const keysArg = args[4];
          if (keysArg !== undefined && ts.isArrayLiteralExpression(keysArg)) {
            fileKeys = keysArg.elements
              .map((element) => (ts.isStringLiteral(element) ? element.text : ''))
              .filter((text) => text !== '')
              .join(', ');
          }
        }
        // schema 字段：strictObject({ field: z.xxx()... }) 的属性。
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'strictObject') {
          const arg = node.arguments[0];
          if (arg !== undefined && ts.isObjectLiteralExpression(arg)) {
            for (const prop of arg.properties) {
              if (!ts.isPropertyAssignment(prop) || prop.initializer === undefined) continue;
              const unwrapped = ConfigDocTable.unwrapZodCall(prop.initializer, source);
              fields.push({
                field: prop.name.getText(source),
                type: unwrapped.base,
                constraint: unwrapped.constraints.join(' '),
                default: ConfigDocTable.zodDefaultOf(prop.initializer, source),
              });
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (sliceId === '') continue;
      for (const field of fields.sort((l, r) => l.field.localeCompare(r.field))) {
        rows.push({
          slice: sliceId,
          owner,
          field: field.field,
          type: field.type,
          constraint: field.constraint,
          default: field.default,
          fileKeys,
        });
      }
    }
    return rows.sort((l, r) => l.slice.localeCompare(r.slice) || l.field.localeCompare(r.field));
  }

  /**
   * 生成两段表的完整文本（含各自字段数说明与合计）。
   * @param root 项目根。
   * @returns 生成区正文、两段字段数与总数。
   */
  public static renderBlock(root: string): {
    readonly text: string;
    readonly publicCount: number;
    readonly resolvedCount: number;
  } {
    const publicRows = ConfigDocTable.extractFields(root, 'public');
    const resolvedRows = ConfigDocTable.extractFields(root, 'resolved');
    const total = publicRows.length + resolvedRows.length;
    const parts = [
      ConfigDocTable.renderSection(publicRows, ConfigDocTable.PUBLIC_SECTION),
      '',
      ConfigDocTable.renderSection(resolvedRows, ConfigDocTable.RESOLVED_SECTION),
      '',
      `**合计 ${String(total)} 个字段（${String(publicRows.length)} 个用户可写 + ${String(resolvedRows.length)} 个仅解析后存在）。**`,
    ];
    // 第三段：已迁移切片的 schema 影子（不计入 config.fields——那些字段已在用户可写段计数）。
    const sliceRows = ConfigDocTable.extractSliceRows(root);
    if (sliceRows.length > 0) {
      parts.push('', ConfigDocTable.renderSliceSection(sliceRows));
    }
    return {
      text: parts.join('\n'),
      publicCount: publicRows.length,
      resolvedCount: resolvedRows.length,
    };
  }

  /**
   * 校验生成区与配置面一致（两段一起比对；行尾归一后再比较）。
   * @param root 项目根。
   * @returns ok 与不一致原因（一致时 reason 为 undefined）。
   */
  public static check(root: string): { readonly ok: boolean; readonly reason: string | undefined } {
    const docPath = join(resolve(root), ConfigDocTable.DOC_PATH);
    if (!existsSync(docPath)) return { ok: false, reason: `缺少 ${ConfigDocTable.DOC_PATH}` };
    const doc = readFileSync(docPath, 'utf8').split('\r\n').join('\n');
    const section = ConfigDocTable.findSection(doc);
    if (section === null) {
      return { ok: false, reason: `${ConfigDocTable.DOC_PATH} 缺少生成区标记（先跑 npm run docs:config 生成）` };
    }
    const block = ConfigDocTable.renderBlock(root);
    const inner = section
      .slice(ConfigDocTable.BEGIN_MARK.length, section.length - ConfigDocTable.END_MARK.length)
      .replace(/^\n+/, '')
      .replace(/\n+$/, '');
    if (inner === block.text) return { ok: true, reason: undefined };
    return {
      ok: false,
      reason:
        `配置表与配置面不一致（用户可写 ${String(block.publicCount)} + 派生 ${String(block.resolvedCount)}）：` +
        ConfigDocTable.firstDiffOf(inner, block.text),
    };
  }

  /**
   * 重生成两段配置表并写回文档（行尾沿用文档现状，避免整篇 EOL 变更）。
   * @param root 项目根。
   * @returns 写入的完整内容与两段/总字段数。
   * @throws 文档或生成区标记缺失时。
   */
  public static generate(root: string): {
    readonly content: string;
    readonly fieldCount: number;
    readonly publicCount: number;
    readonly resolvedCount: number;
  } {
    const docPath = join(resolve(root), ConfigDocTable.DOC_PATH);
    if (!existsSync(docPath)) throw new Error(`缺少 ${ConfigDocTable.DOC_PATH}`);
    const raw = readFileSync(docPath, 'utf8');
    const doc = raw.split('\r\n').join('\n');
    const section = ConfigDocTable.findSection(doc);
    if (section === null) {
      throw new Error(`${ConfigDocTable.DOC_PATH} 缺少生成区标记；请先插入 BEGIN_MARK 与 END_MARK 两行`);
    }
    const block = ConfigDocTable.renderBlock(root);
    const next = doc.replace(section, `${ConfigDocTable.BEGIN_MARK}\n${block.text}\n${ConfigDocTable.END_MARK}`);
    const content = raw.includes('\r\n') ? next.split('\n').join('\r\n') : next;
    writeFileSync(docPath, content);
    return {
      content,
      fieldCount: block.publicCount + block.resolvedCount,
      publicCount: block.publicCount,
      resolvedCount: block.resolvedCount,
    };
  }

  /**
   * CLI 入口。
   * @param argv 参数（不含 node 与脚本路径）。
   * @returns 退出码（0 通过 / 1 失败）。
   */
  public static run(argv: readonly string[]): number {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    if (argv.includes('--check')) {
      const verdict = ConfigDocTable.check(root);
      if (!verdict.ok) {
        console.error(`[docs:config] 失败 —— ${String(verdict.reason)}`);
        console.error('  跑 npm run docs:config 重新生成；确属配置面变更请一并提交新表。');
        return 1;
      }
      const block = ConfigDocTable.renderBlock(root);
      console.log(
        `[docs:config] OK —— 两段配置表与配置面一致（用户可写 ${String(block.publicCount)} + 派生 ${String(block.resolvedCount)} = ${String(block.publicCount + block.resolvedCount)} 个字段）`,
      );
      return 0;
    }
    try {
      const written = ConfigDocTable.generate(root);
      const eol = written.content.includes('\r\n') ? 'CRLF' : 'LF';
      console.log(
        `[docs:config] 已重生成两段配置表（用户可写 ${String(written.publicCount)} + 派生 ${String(written.resolvedCount)} = ${String(written.fieldCount)} 个字段，行尾 ${eol}）`,
      );
      return 0;
    } catch (error) {
      console.error(`[docs:config] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }

  /**
   * 取段落源配置。
   * @param which 段标识。
   * @returns 段源与说明。
   */
  private static sectionOfWhich(which: ConfigTableWhich): ConfigTableSection {
    return which === 'resolved' ? ConfigDocTable.RESOLVED_SECTION : ConfigDocTable.PUBLIC_SECTION;
  }

  /**
   * 渲染一段表格（标题含段语义与字段数，避免「这两张表是什么」靠读者猜）。
   * @param rows 字段行。
   * @param section 段配置。
   * @returns 表格文本。
   */
  private static renderSection(rows: readonly ConfigFieldRow[], section: ConfigTableSection): string {
    const lines = [
      `**${section.label}（${String(rows.length)} 个；生成自 \`${section.source}\`，此表由脚本生成勿手改）。${section.semantics}：**`,
      '',
      '| 字段 | 必选 | 类型 |',
      '| --- | --- | --- |',
    ];
    for (const row of rows) {
      lines.push(`| \`${row.name}\` | ${row.optional ? '可选' : '必填'} | \`${row.type.replace(/\|/g, '\\|')}\` |`);
    }
    return lines.join('\n');
  }

  /**
   * 渲染第三段「已迁移切片配置表」（schema 的影子，字段值显示非空部分）。
   * @param rows 切片字段行。
   * @returns 表格文本。
   */
  private static renderSliceSection(rows: readonly SliceFieldRow[]): string {
    const lines = [
      `**已迁移配置切片（${String(rows.length)} 个字段；生成自 \`${ConfigDocTable.SLICE_DIR}/*.ts\` 的 zod schema，此表由脚本生成勿手改）。字段默认值/约束以 schema 为准；与上面两段重叠的字段不重复计入合计：**`,
      '',
      '| 切片 | owner | 字段 | 基类型 | 约束 | 默认值 | 文件键 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const row of rows) {
      lines.push(
        `| \`${row.slice}\` | \`${row.owner}\` | \`${row.field}\` | \`${row.type}\` | \`${row.constraint}\` | \`${row.default}\` | \`${row.fileKeys}\` |`,
      );
    }
    return lines.join('\n');
  }

  /**
   * 取文档中的生成区（含两行标记）。
   * @param doc 文档全文（已归一行尾）。
   * @returns 生成区文本；标记缺失或有交集时为 null。
   */
  private static findSection(doc: string): string | null {
    const begin = doc.indexOf(ConfigDocTable.BEGIN_MARK);
    const end = doc.indexOf(ConfigDocTable.END_MARK);
    if (begin < 0 || end < 0 || end < begin) return null;
    return doc.slice(begin, end + ConfigDocTable.END_MARK.length);
  }

  /**
   * 定位首处差异（数量相同的漂移若只报「N vs N」无法定位）。
   * @param actual 文档侧文本。
   * @param expected 生成侧文本。
   * @returns 一行描述（含行号与两侧内容）。
   */
  private static firstDiffOf(actual: string, expected: string): string {
    const got = actual.split('\n');
    const want = expected.split('\n');
    const limit = Math.max(got.length, want.length);
    for (let index = 0; index < limit; index += 1) {
      const left = got[index];
      const right = want[index];
      if (left === right) continue;
      const line = String(index + 1);
      if (left === undefined) return `文档少了第 ${line} 行（应为 ${ConfigDocTable.clip(right)}）`;
      if (right === undefined) return `文档多了第 ${line} 行（${ConfigDocTable.clip(left)}）`;
      return `第 ${line} 行不一致：文档 ${ConfigDocTable.clip(left)} / 配置面 ${ConfigDocTable.clip(right)}`;
    }
    return `文档 ${String(got.length)} 行 vs 配置面 ${String(want.length)} 行`;
  }

  /**
   * 截断过长的差异行。
   * @param text 差异行。
   * @returns 加引号的显示串（≤90 字符）。
   */
  private static clip(text: string | undefined): string {
    const value = (text ?? '').trim();
    return value.length <= 90 ? `「${value}」` : `「${value.slice(0, 90)}…」`;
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

if (ConfigDocTable.isMain()) {
  process.exit(ConfigDocTable.run(process.argv.slice(2)));
}
