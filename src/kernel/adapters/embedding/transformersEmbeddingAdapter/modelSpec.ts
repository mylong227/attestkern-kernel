import type { PrefixMode } from "./prefixMode.ts";

/** 单个模型的规格（HF id + 维度 + 前缀模式 + pooling）。 */
export interface ModelSpec {
  /** HF Hub 模型 id（transformers.js 需要 ONNX 权重，通常用 Xenova/* 镜像）。 */
  readonly id: string;
  /** 输出向量维度（余弦无关维度，但需如实上报供诊断）。 */
  readonly dim: number;
  /** 前缀模式；e5 家族要求 query/passage 前缀。 */
  readonly prefix?: PrefixMode;
  /**
   * pooling 模式。encoder 类（minilm/e5/gte/jina）用 'mean'；
   * decoder-only 代码嵌入（bge-code-v1 / Qwen3-Embedding）必须用 'last'
   * （取最后注意力 token，即 [EOS] 隐藏态），否则向量语义错位。
   * 默认 'mean'（保持历史行为）。
   */
  readonly pooling?: 'mean' | 'cls' | 'last';
}
