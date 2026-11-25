
/** transformers.js 的 Tensor 最小形状（feature-extraction 输出）。 */
export interface HFTensor {
  dims: number[];
  tolist(): number[][];
}
