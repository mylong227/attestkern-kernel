import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import { Bm25Index } from './bm25Index.ts';

/**
 * @beta
 * 工具语义检索引擎（#M1）：BM25 索引工具名 / 描述 / 参数，
 * 按自然语言查询返回最相关工具定义（top-K）。
 */
export class ToolIndex {
  private tools: readonly ToolDefinition[];
  private index: Bm25Index;

  public constructor(tools: readonly ToolDefinition[]) {
    this.tools = [...tools];
    this.index = this.build(this.tools);
  }

  /** 重建索引（工具集变化后调用，如热加载新工具）。
   * @returns 无返回值。
   */
  public reindex(tools: readonly ToolDefinition[]): void {
    this.tools = [...tools];
    this.index = this.build(this.tools);
  }

  /**
   * 检索：返回排序后的工具定义（top-K）。空查询返回空数组。
   *
   * 2026-11-08 审计 P3：`limit <= 0` 旧实现被 `Math.max(1, limit)` 强改为 1
   * （调用方明确要求「不要结果」却仍拿到一条）。现直接返回空数组。
   * @param query 自然语言查询。
   * @param limit 最多返回条数（<=0 ⇒ 空数组）。
   * @returns 排序后的工具定义。
   */
  public search(query: string, limit: number): ToolDefinition[] {
    const trimmed = query.trim();
    if (trimmed === '' || limit <= 0) {
      return [];
    }
    const hits = this.index.search(Bm25Index.tokenize(trimmed), Math.floor(limit));
    const result: ToolDefinition[] = [];
    for (const hit of hits) {
      const tool = this.tools[hit.id];
      if (tool !== undefined) {
        result.push(tool);
      }
    }
    return result;
  }

  /** 当前索引的工具数。 */
  public get size(): number {
    return this.tools.length;
  }

  private build(tools: readonly ToolDefinition[]): Bm25Index {
    const index = new Bm25Index();
    index.addDocuments(tools.map((tool) => Bm25Index.tokenize(this.searchableText(tool))));
    return index;
  }

  /**
   * 可检索文本：工具名（含空格化形式）+ 描述 + 各参数名与描述。
   *
   * 2026-11-08 审计 P3：JSDoc 承诺「参数名」可检索，旧实现只 push 参数描述 ⇒
   * 搜 `output_path` 找不到定义了该参数的工具。现把参数名（原样 + 下划线空格化）
   * 一并纳入；参数描述保留。
   * @param tool 工具定义。
   * @returns 供 BM25 分词的空白拼接文本。
   */
  private searchableText(tool: ToolDefinition): string {
    const parts: string[] = [tool.name, tool.name.replace(/_/g, ' '), tool.description];
    for (const [name, value] of Object.entries(tool.parameters.properties)) {
      parts.push(name, name.replace(/_/g, ' '));
      if (typeof value !== 'object' || value === null) {
        continue;
      }
      const record = value as Record<string, unknown>;
      if (typeof record.description === 'string') {
        parts.push(record.description);
      }
    }
    return parts.join(' ');
  }
}
