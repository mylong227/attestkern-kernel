import type { EmbeddingPort } from '../../../../contracts/ports/model/embedding/embeddingPort.ts';

/** 构造选项。 */
export interface DiskCachedEmbeddingOptions {
  /** 内层嵌入端口（真实编码器）。 */
  readonly inner: EmbeddingPort;
  /**
   * 缓存文件前缀：会生成 `<prefix>.keys`（每行一个键）与 `<prefix>.f32`（Float32 向量顺序拼接）。
   * 为 `undefined` 时**不落盘**，退化为纯内存缓存（装配层无法解析出可写目录时的诚实降级）。
   */
  readonly cacheDir?: string | undefined;
  /** 缓存文件基名（缺省 `embedding`），允许多模型在同一目录下并存。 */
  readonly cacheName?: string | undefined;
  /** 单次调用内层的批大小（控制内存峰值；缺省 64）。 */
  readonly batchSize?: number | undefined;
  /** 脏条目累计到多少条才自动落盘（缺省 512；越小越安全、越大越省 IO）。 */
  readonly flushThreshold?: number | undefined;
  /**
   * 内存镜像字节预算（M90，缺省 256 MiB，与 `CorpusIndexCache.maxBytes` 同口径；0 = 无上界）。
   *
   * 为什么必须有：磁盘文件是完整事实源，但内存镜像（键表 + 索引 + Float32Array）此前
   * **没有任何上限**——大语料长期运行进程下随唯一文本数无界增长（其它嵌入缓存
   * `EmbeddingContentCache` 8192 条 / `CorpusIndexCache` 256MiB 均有界，唯独这里漏了）。
   * 超预算即淘汰**最旧一半**（磁盘在下次 flush 前仍保留全量历史）；被淘汰行未及落盘的
   * 向量在重启后回源重编码（缓存只是加速层，不构成正确性问题）。
   */
  readonly maxMemoryBytes?: number | undefined;
}
