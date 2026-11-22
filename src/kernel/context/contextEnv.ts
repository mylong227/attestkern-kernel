/**
 * 检索上下文的环境旋钮（一次解析，跨查询快照）。
 *
 * 2026-11-22 收敛：这些 `OMNI_*` 此前散落在 `RecallKnobs`（10 处）、`RepoMapContextEngine`
 * （4 处）、`CorpusIndexFactory` / `SemanticIndex`（各 1 处）——同一开关在不同入口可能
 * 读到不同默认值，且 `process.env` 直读点无法集中审计。现在由本类在**构造时一次性解析**
 * 成只读值对象，调用方显式传递；缺省构造仍读进程环境（兼容既有装配）。
 *
 * 解析纪律：空串 / NaN / 小于下界一律回落默认；`0` 是合法值（不能 `||` 兜底）。
 */
export class ContextEnv {
  /** RRF 融合常数 k（默认 60，最小 1）。 */
  public readonly rrfK: number;
  /** 语义路 RRF 权重（默认 1，最小 0）。 */
  public readonly semWeight: number;
  /** BM25 保护位（默认 0，最小 0）。 */
  public readonly bm25Floor: number;
  /** 是否启用符号→文件融合（默认开；`OMNI_MERGE_SYMBOLS=0` 关）。 */
  public readonly mergeSymbols: boolean;
  /** 是否启用分块语义召回（默认关；`=1` 开）。 */
  public readonly chunkRecall: boolean;
  /** 是否使用全文文件文档（默认关；`=1` 开）。 */
  public readonly fullFileDoc: boolean;
  /** 文件语义文档表示模式（默认 `snip`；`OMNI_DOC_MODE=id` 切 id）。 */
  public readonly docMode: 'snip' | 'id';
  /** 是否启用稀疏引用图第四路（默认关；`=1` 开）。 */
  public readonly graphSignal: boolean;
  /** 第四路 RRF 权重（默认 1，最小 0）。 */
  public readonly graphWeight: number;
  /** 载荷投送形态（默认 `tiered`；`OMNI_PAYLOAD=full` 回退全大纲）。 */
  public readonly payload: 'full' | 'tiered';
  /** 是否开启词法精排（默认关；`OMNI_RERANK=1` 开）。 */
  public readonly rerank: boolean;
  /** 是否开启 PRF 查询扩展（默认关；`OMNI_RM3=1` 开）。 */
  public readonly prf: boolean;

  private constructor(values: {
    readonly rrfK: number;
    readonly semWeight: number;
    readonly bm25Floor: number;
    readonly mergeSymbols: boolean;
    readonly chunkRecall: boolean;
    readonly fullFileDoc: boolean;
    readonly docMode: 'snip' | 'id';
    readonly graphSignal: boolean;
    readonly graphWeight: number;
    readonly payload: 'full' | 'tiered';
    readonly rerank: boolean;
    readonly prf: boolean;
  }) {
    this.rrfK = values.rrfK;
    this.semWeight = values.semWeight;
    this.bm25Floor = values.bm25Floor;
    this.mergeSymbols = values.mergeSymbols;
    this.chunkRecall = values.chunkRecall;
    this.fullFileDoc = values.fullFileDoc;
    this.docMode = values.docMode;
    this.graphSignal = values.graphSignal;
    this.graphWeight = values.graphWeight;
    this.payload = values.payload;
    this.rerank = values.rerank;
    this.prf = values.prf;
  }

  /**
   * 从环境变量解析（一次快照；之后环境变化不影响已构造实例）。
   *
   * @param env 环境表（测试可注入；缺省 `process.env`）。
   * @returns 只读旋钮对象。
   */
  public static fromProcess(env: NodeJS.ProcessEnv = process.env): ContextEnv {
    return new ContextEnv({
      rrfK: ContextEnv.numeric(env['OMNI_RRF_K'], 60, 1),
      semWeight: ContextEnv.numeric(env['OMNI_SEM_WEIGHT'], 1, 0),
      bm25Floor: ContextEnv.numeric(env['OMNI_BM25_FLOOR'], 0, 0),
      mergeSymbols: env['OMNI_MERGE_SYMBOLS'] !== '0',
      chunkRecall: env['OMNI_CHUNK_RECALL'] === '1',
      fullFileDoc: env['OMNI_FULL_FILE_DOC'] === '1',
      docMode: env['OMNI_DOC_MODE'] === 'id' ? 'id' : 'snip',
      graphSignal: env['OMNI_GRAPH_SIGNAL'] === '1',
      graphWeight: ContextEnv.numeric(env['OMNI_GRAPH_WEIGHT'], 1, 0),
      payload: env['OMNI_PAYLOAD'] === 'full' ? 'full' : 'tiered',
      rerank: env['OMNI_RERANK'] === '1',
      prf: env['OMNI_RM3'] === '1',
    });
  }

  /**
   * 数值解析：空串 / 非法 / 小于下界回落默认；0 合法。
   *
   * @param raw 环境变量原文。
   * @param fallback 默认值。
   * @param min 允许的最小值（含）。
   * @returns 有限数值。
   */
  private static numeric(raw: string | undefined, fallback: number, min: number): number {
    if (raw === undefined || raw.trim() === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min ? value : fallback;
  }
}
