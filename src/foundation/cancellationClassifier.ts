/** foundation 归属（阶段3步骤3.4-a）：取消分类（CancellationClassifier），零依赖纯算法叶子，不碰 I/O/env/时钟/业务实现。 */
import { CancelledError } from './cancelledError.ts';

/**
 * 取消分类单一真源（M49 取消语义完整性）。
 *
 * 「这次失败是不是用户取消」有两类证据，历史上两处手写组合（`stepToolExecutor` 的
 * `isCancellation(error) || signal?.aborted === true`、协议层只看其一）必然漂移：
 *  1. 错误本体是结构化 `CancelledError`（适配器/门禁显式抛出）；
 *  2. 信号已中止但底层把 abort 表达成任意错误（fetch AbortError / 超时包装）。
 * 两者任一成立即取消——取消不是失败，不得伪装成 policy-denial 或 RUN_ERROR。
 */
export class CancellationClassifier {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 判定一次失败是否属于取消。
   * @param error 捕获到的错误。
   * @param signal 关联的取消信号（可缺省；已中止即视为取消）。
   * @returns 属于取消为 true。
   */
  public static isCancelled(error: unknown, signal?: AbortSignal | undefined): boolean {
    return CancelledError.is(error) || signal?.aborted === true;
  }
}
