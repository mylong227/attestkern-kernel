#!/usr/bin/env node
/**
 * 从配置面 AST 生成 API.md 的两段配置表；`--check` 同时校验两段与配置面一致。
 *
 * 两段的分工（与 `drift:check` 的 `config.fields` 同口径）：
 *  - 用户可写段：`AttestConfig` 自身声明的顶层字段（可写进 attestkern.json / create 入参）；
 *  - 解析后段：`ResolvedConfig` 自身声明的派生字段（仅 `ConfigFactory.build` 之后存在，不可写）。
 * 两段字段数之和即 `config.fields`，防止「只登记用户面」或「只登记派生面」的半张表漂移。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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

/** 生成表的段标识（`extractFields` 的入参；避免调用方拼源文件路径）。 */
type ConfigTableWhich = 'public' | 'resolved';

export class ConfigDocTable {
  public static readonly CONFIG_SOURCE = 'src/contracts/ports/config/attestConfig.ts';
  public static readonly RESOLVED_SOURCE = 'src/contracts/ports/config/resolvedConfig.ts';
  public static readonly DOC_PATH = 'docs/API.md';
  public static readonly BEGIN_MARK = '<!-- config-table:begin（scripts/configDocTable.ts 生成，勿手改；漂移跑 npm run docs:config:check） -->';
  public static readonly END_MARK = '<!-- config-table:end -->';

  /** 用户可写配置面：`AttestConfig` 自身声明的字段。 */
  private static readonly PUBLIC_SECTION: ConfigTableSection = {
    source: ConfigDocTable.CONFIG_SOURCE,
    interfaceName: 'AttestConfig',
    label: '用户可写 `AttestConfig` 顶层字段',
    semantics: '可写进 `attestkern.json` 或 `AttestKernel.create({ config })`；`ResolvedConfig` 的派生字段不在此列',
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
    const text = [
      ConfigDocTable.renderSection(publicRows, ConfigDocTable.PUBLIC_SECTION),
      '',
      ConfigDocTable.renderSection(resolvedRows, ConfigDocTable.RESOLVED_SECTION),
      '',
      `**合计 ${String(total)} 个字段（${String(publicRows.length)} 个用户可写 + ${String(resolvedRows.length)} 个仅解析后存在）。**`,
    ].join('\n');
    return { text, publicCount: publicRows.length, resolvedCount: resolvedRows.length };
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
