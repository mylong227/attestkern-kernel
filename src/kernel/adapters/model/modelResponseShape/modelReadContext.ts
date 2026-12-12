
/**
 * 响应体读取的归因上下文（R3-U7 错误归因矩阵的输入）。
 *
 * 为什么需要它：`fetch` 的响应体读取失败（`reader.read()` reject）在 Node 里只有
 * `AbortError` 一个名字——**空闲超时**与**调用方取消**长着同一张脸。二者处置完全不同：
 *  - 空闲超时：可重试（504），重放可能成功；
 *  - 调用方取消：不可重试，必须原样上抛（取消不是失败）。
 * 唯一能区分它们的证据在 `RequestStallGuard.timedOut` 上，故由适配器把「本次请求是否
 * 因空闲超时被中止」以惰性回调传进来；不传 = 无空闲超时守卫（归因矩阵退化为
 * malformed / 取消两档）。
 */
export interface ModelReadContext {
  /** 本次请求是否因**空闲超时**被中止（返回 true 时按可重试的读取超时归因）。 */
  readonly timedOutOf?: (() => boolean) | undefined;
}
