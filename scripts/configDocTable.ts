#!/usr/bin/env node
/** 从配置面 AST 生成 API.md 配置表；`--check` 校验文档与配置面一致。 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export class ConfigDocTable {
  public static readonly CONFIG_SOURCE = 'src/contracts/ports/config/attestConfig.ts';
  public static readonly DOC_PATH = 'docs/API.md';
  public static readonly BEGIN_MARK = '<!-- config-table:begin（scripts/configDocTable.ts 生成，勿手改；漂移跑 npm run docs:config:check） -->';
  public static readonly END_MARK = '<!-- config-table:end -->';

  private constructor() {}

  /**
   * 提取 `AttestConfig` 顶层字段。
   * @param root 项目根。
   * @returns 字段行（按名称字母序，保证 diff 稳定）。
   */
  public static extractFields(root: string): readonly { name: string; optional: boolean; type: string }[] {
    const file = join(resolve(root), ConfigDocTable.CONFIG_SOURCE);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const rows: { name: string; optional: boolean; type: string }[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === 'AttestConfig') {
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
      throw new Error(`未在 ${ConfigDocTable.CONFIG_SOURCE} 中找到 AttestConfig 顶层字段`);
    }
    return rows.sort((left, right) => left.name.localeCompare(right.name));
  }

  /**
   * 生成 markdown 表格。
   * @param rows 字段行。
   * @returns 表格文本（含表头与计数说明）。
   */
  public static renderTable(rows: readonly { name: string; optional: boolean; type: string }[]): string {
    const lines = [
      `**\`AttestConfig\` 顶层字段（${String(rows.length)} 个；生成自 \`${ConfigDocTable.CONFIG_SOURCE}\`，此表由脚本生成勿手改；\`ResolvedConfig\` 另有派生字段与 \`attestkern.json\` 段结构不在本表）：**`,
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
   * 校验生成区与配置面一致（行尾归一后再比较）。
   * @param root 项目根。
   * @returns ok 与不一致原因（一致时 reason 为 undefined）。
   */
  public static check(root: string): { readonly ok: boolean; readonly reason: string | undefined } {
    const docPath = join(resolve(root), ConfigDocTable.DOC_PATH);
    if (!existsSync(docPath)) return { ok: false, reason: `缺少 ${ConfigDocTable.DOC_PATH}` };
    const doc = readFileSync(docPath, 'utf8').split('\r\n').join('\n');
    const section = ConfigDocTable.sectionOf(doc);
    if (section === null) {
      return { ok: false, reason: `${ConfigDocTable.DOC_PATH} 缺少生成区标记（先跑 npm run docs:config 生成）` };
    }
    const table = ConfigDocTable.renderTable(ConfigDocTable.extractFields(root));
    const inner = section
      .slice(ConfigDocTable.BEGIN_MARK.length, section.length - ConfigDocTable.END_MARK.length)
      .replace(/^\n+/, '')
      .replace(/\n+$/, '');
    if (inner === table) return { ok: true, reason: undefined };
    return { ok: false, reason: `配置表与配置面不一致：${ConfigDocTable.firstDiffOf(inner, table)}` };
  }

  /**
   * 重生成配置表并写回文档（行尾沿用文档现状，避免整篇 EOL 变更）。
   * @param root 项目根。
   * @returns 写入的完整内容与字段数。
   * @throws 文档或生成区标记缺失时。
   */
  public static generate(root: string): { readonly content: string; readonly fieldCount: number } {
    const docPath = join(resolve(root), ConfigDocTable.DOC_PATH);
    if (!existsSync(docPath)) throw new Error(`缺少 ${ConfigDocTable.DOC_PATH}`);
    const raw = readFileSync(docPath, 'utf8');
    const doc = raw.split('\r\n').join('\n');
    const section = ConfigDocTable.sectionOf(doc);
    if (section === null) {
      throw new Error(`${ConfigDocTable.DOC_PATH} 缺少生成区标记；请先插入 BEGIN_MARK 与 END_MARK 两行`);
    }
    const table = ConfigDocTable.renderTable(ConfigDocTable.extractFields(root));
    const next = doc.replace(section, `${ConfigDocTable.BEGIN_MARK}\n${table}\n${ConfigDocTable.END_MARK}`);
    const content = raw.includes('\r\n') ? next.split('\n').join('\r\n') : next;
    writeFileSync(docPath, content);
    return { content, fieldCount: (table.match(/^\| `/gm) ?? []).length };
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
      const table = ConfigDocTable.renderTable(ConfigDocTable.extractFields(root));
      console.log(`[docs:config] OK —— 配置表与配置面一致（${String((table.match(/^\| `/gm) ?? []).length)} 个字段）`);
      return 0;
    }
    try {
      const written = ConfigDocTable.generate(root);
      const eol = written.content.includes('\r\n') ? 'CRLF' : 'LF';
      console.log(`[docs:config] 已重生成配置表（${String(written.fieldCount)} 个字段，行尾 ${eol}）`);
      return 0;
    } catch (error) {
      console.error(`[docs:config] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }

  /**
   * 取文档中的生成区（含两行标记）。
   * @param doc 文档全文（已归一行尾）。
   * @returns 生成区文本；标记缺失或有交集时为 null。
   */
  private static sectionOf(doc: string): string | null {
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
