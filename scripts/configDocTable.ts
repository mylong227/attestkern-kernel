#!/usr/bin/env node
/**
 * API.md 配置表生成器（C1，2026-12-10）：把「文档配置表与配置面漂移」从叙事变成机检。
 *
 * 问题：`docs/API.md` §4 的字段表是**手工维护**的——`OmniHarnessConfig` 现有 106 个顶层
 * 字段，文档表只列 35 个键，且新字段（如 S1 的 `riskAcknowledgement`）不会自动进表。
 * 手写表注定滞后；滞后没人发现。
 *
 * 闭环：
 *  - `node scripts/configDocTable.ts`            从 `omniHarnessConfig.ts` 的 AST 提取
 *                                                顶层字段全集（名/必选性/类型摘要），生成
 *                                                **带生成标记的完整表格**，替换 API.md 中
 *                                                `config-table:begin` 与 `config-table:end`
 *                                                标记之间的内容；
 *  - `node scripts/configDocTable.ts --check`    只校验：文档中的生成区与重新生成的表格
 *                                                逐字节一致，漂移即 exit 1（CI/verify 可挂）。
 *
 * 设计约束：
 * - 不新增依赖：TypeScript 编译器 API（已在 devDependencies）。
 * - 表格按字母序稳定输出——字段顺序无关语义，字母序让 diff 最小。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export class ConfigDocTable {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 配置面源文件（唯一事实源）。 */
  public static readonly CONFIG_SOURCE = 'src/contracts/ports/config/omniHarnessConfig.ts';
  /** 文档目标。 */
  public static readonly DOC_PATH = 'docs/API.md';
  /** 生成区标记（begin 行内含生成器名，防止手改后无出处）。 */
  public static readonly BEGIN_MARK = '<!-- config-table:begin（scripts/configDocTable.ts 生成，勿手改；漂移跑 npm run docs:config:check） -->';
  public static readonly END_MARK = '<!-- config-table:end -->';

  /**
   * 提取 `OmniHarnessConfig` 顶层字段：名称 / 是否可选 / 类型首行摘要。
   * @param root 仓库根。
   * @returns 字段行数组（按名称字母序）。
   */
  public static extractFields(root: string): readonly { name: string; optional: boolean; type: string }[] {
    const file = join(resolve(root), ConfigDocTable.CONFIG_SOURCE);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const rows: { name: string; optional: boolean; type: string }[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === 'OmniHarnessConfig') {
        for (const member of node.members) {
          if (ts.isPropertySignature(member) && member.name !== undefined) {
            const rawType = member.type?.getText(source) ?? '';
            // 类型摘要：换行折叠、多空白归一——表格可读优先，语义以源文件为准。
            const summary = rawType.split('\n').map((l) => l.trim()).join(' ').replace(/\s+/g, ' ');
            rows.push({
              name: member.name.getText(source),
              optional: member.questionToken !== undefined,
              type: summary,
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (rows.length === 0) {
      throw new Error(`未在 ${ConfigDocTable.CONFIG_SOURCE} 中找到 OmniHarnessConfig 顶层字段（扫描面为空不得判 OK）`);
    }
    return rows.sort((left, right) => left.name.localeCompare(right.name));
  }

  /**
   * 生成 markdown 表格文本（含表头与计数说明；稳定输出）。
   * @param rows 字段行。
   * @returns 表格文本（末尾无多余空行）。
   */
  public static renderTable(rows: readonly { name: string; optional: boolean; type: string }[]): string {
    const lines = [
      `**全量配置字段（${String(rows.length)} 个；生成自 \`${ConfigDocTable.CONFIG_SOURCE}\`，此表由脚本生成勿手改）：**`,
      '',
      '| 字段 | 必选 | 类型 |',
      '| --- | --- | --- |',
    ];
    for (const row of rows) {
      const type = row.type.replace(/\|/g, '\\|');
      lines.push(`| \`${row.name}\` | ${row.optional ? '可选' : '必填'} | \`${type}\` |`);
    }
    return lines.join('\n');
  }

  /** 当前文档中的生成区文本（缺失返回 null）。 */
  private static sectionOf(doc: string): string | null {
    const begin = doc.indexOf(ConfigDocTable.BEGIN_MARK);
    const end = doc.indexOf(ConfigDocTable.END_MARK);
    if (begin < 0 || end < 0 || end < begin) return null;
    return doc.slice(begin, end + ConfigDocTable.END_MARK.length);
  }

  /** CLI：`--check` 校验漂移；缺省生成并写盘。 */
  public static run(argv: readonly string[]): number {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const check = argv.includes('--check');
    const docPath = join(root, ConfigDocTable.DOC_PATH);
    if (!existsSync(docPath)) {
      console.error(`[docs:config] 失败 —— 缺少 ${ConfigDocTable.DOC_PATH}`);
      return 1;
    }
    const doc = readFileSync(docPath, 'utf8');
    const table = ConfigDocTable.renderTable(ConfigDocTable.extractFields(root));
    const section = ConfigDocTable.sectionOf(doc);
    if (check) {
      if (section === null) {
        console.error(`[docs:config] 失败 —— ${ConfigDocTable.DOC_PATH} 缺少生成区标记（先跑 npm run docs:config 生成）`);
        return 1;
      }
      // 生成区内部：标记行之间应与 renderTable 输出一致。
      const inner = section.slice(ConfigDocTable.BEGIN_MARK.length, section.length - ConfigDocTable.END_MARK.length)
        .replace(/^\n+/, '').replace(/\n+$/, '');
      if (inner !== table) {
        const wantCount = (table.match(/^\| `/gm) ?? []).length;
        const gotCount = (inner.match(/^\| `/gm) ?? []).length;
        console.error(
          `[docs:config] 失败 —— 配置表漂移（文档 ${String(gotCount)} 字段行 vs 配置面 ${String(wantCount)} 字段行）。` +
            '跑 npm run docs:config 重新生成；确属配置面变更请一并提交新表。',
        );
        return 1;
      }
      console.log(`[docs:config] OK —— 配置表与配置面一致（${String((table.match(/^\| `/gm) ?? []).length)} 个字段）`);
      return 0;
    }
    if (section === null) {
      console.error(`[docs:config] 失败 —— ${ConfigDocTable.DOC_PATH} 缺少生成区标记；请先在 §4 手工插入 ${ConfigDocTable.BEGIN_MARK} 与 ${ConfigDocTable.END_MARK} 两行`);
      return 1;
    }
    const next = doc.replace(section, `${ConfigDocTable.BEGIN_MARK}\n${table}\n${ConfigDocTable.END_MARK}`);
    writeFileSync(docPath, next);
    console.log(`[docs:config] 已重生成配置表（${String((table.match(/^\| `/gm) ?? []).length)} 个字段）；跑 npm run docs:config:check 可复核`);
    return 0;
  }

  /** 是否由 node 直接执行。 */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ConfigDocTable.isMain()) {
  process.exit(ConfigDocTable.run(process.argv.slice(2)));
}
