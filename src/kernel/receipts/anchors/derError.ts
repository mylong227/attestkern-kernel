/**
 * DER/BER 解码错误（内部信号，不跨越公开 API 边界）。
 *
 * 为什么单独成类：`Rfc3161Verifier.verify` 是公开复核 API，畸形令牌必须转成
 * **结构化问题码**（`ANCHOR_MALFORMED`）返回，绝不把解码异常抛给调用方。
 * 解码器内部用它做早失败，公开边界统一 `catch` 并如实降级。
 */
export class DerError extends Error {
  /**
   * @param message 具体违例（尽量带标签/偏移，便于定位伪造令牌）。
   */
  public constructor(message: string) {
    super(message);
    this.name = 'DerError';
  }
}
