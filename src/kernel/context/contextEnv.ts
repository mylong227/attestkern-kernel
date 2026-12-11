/**
 * 检索上下文旋钮（值对象，默认值单源）。
 *
 * 2026-11-22 收敛：这些旋钮此前由 12 个 `ATTESTKERN_*` 环境变量驱动（`ATTESTKERN_RRF_K` /
 * `ATTESTKERN_SEM_WEIGHT` / `ATTESTKERN_BM25_FLOOR` / `ATTESTKERN_MERGE_SYMBOLS` / `ATTESTKERN_CHUNK_RECALL` /
 * `ATTESTKERN_FULL_FILE_DOC` / `ATTESTKERN_DOC_MODE` / `ATTESTKERN_GRAPH_SIGNAL` / `ATTESTKERN_GRAPH_WEIGHT` /
 * `ATTESTKERN_PAYLOAD` / `ATTESTKERN_RERANK` / `ATTESTKERN_RM3`）。它们是**评测参数**而非部署配置：
 * 默认全部固定，需要对照实验时经 `RepoMapContextOptions` / `RecallKnobs` 的显式参数传入，
 * 不再以进程环境作为隐式全局开关。这样同一进程内的评测/生产不会被 env 串味，也让
 * `drift:check` 的配置面只统计真正的运维旋钮。
 */
export class ContextEnv {
  /** RRF 融合常数 k。 */
  public readonly rrfK: number;
  /** 语义路 RRF 权重。 */
  public readonly semWeight: number;
  /** BM25 保护位（0 = 关闭）。 */
  public readonly bm25Floor: number;
  /** 是否启用符号→文件融合。 */
  public readonly mergeSymbols: boolean;
  /** 是否启用分块语义召回。 */
  public readonly chunkRecall: boolean;
  /** 是否使用全文文件文档。 */
  public readonly fullFileDoc: boolean;
  /** 文件语义文档表示模式。 */
  public readonly docMode: 'snip' | 'id';
  /** 是否启用稀疏引用图第四路。 */
  public readonly graphSignal: boolean;
  /** 第四路 RRF 权重。 */
  public readonly graphWeight: number;
  /** 载荷投送形态。 */
  public readonly payload: 'full' | 'tiered';
  /** 是否开启词法精排。 */
  public readonly rerank: boolean;
  /** 是否开启 PRF 查询扩展。 */
  public readonly prf: boolean;

  private constructor() {
    this.rrfK = 60;
    this.semWeight = 1;
    this.bm25Floor = 0;
    this.mergeSymbols = true;
    this.chunkRecall = false;
    this.fullFileDoc = false;
    this.docMode = 'snip';
    this.graphSignal = false;
    this.graphWeight = 1;
    this.payload = 'tiered';
    this.rerank = false;
    this.prf = false;
  }

  /**
   * 出厂默认值（不可变；全进程共享一份）。
   *
   * @returns 默认旋钮。
   */
  public static defaults(): ContextEnv {
    return ContextEnv.shared;
  }

  /** 默认实例（构造一次；字段全 readonly）。 */
  private static readonly shared = new ContextEnv();
}
