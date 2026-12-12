import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import { DurableJsonlAppender } from "../../util/durableJsonlAppender.ts";

/**
 * 回执追加器：串行 append 到 JSONL，确保链序与文件行序一致。
 *
 * ## 口径（R4/p08-5）
 *
 * 1. **单一写入器**：落盘委托 `DurableJsonlAppender`（`ReceiptChain` 持久化用的同一个
 *    写入器：崩溃一致 + fsync + 撕裂尾行自愈）。旧实现自带第二份 `mkdir` + `appendFile`，
 *    既没有 fsync 也不自愈残行，正是 AGENTS §5「第二份手写 = 收敛信号」要收敛的形态。
 * 2. **失败可观测**：`append` 仍按次 reject（单次失败不毒死后续队列），但本类记下**首个**
 *    失败，`flush()` 据此如实 reject——「内存有、盘上没有」不得以 resolve 收场。
 *    静默吞错的旧行为（`run.catch(() => undefined)` 后 `flush()` 返回该 promise）已删除。
 */
export class ReceiptAppender {
  /** 实际落盘写入器（与回执链同源）。 */
  private readonly writer: DurableJsonlAppender;
  /** 串行队列（保证链序）。 */
  private tail: Promise<void> = Promise.resolve();
  /** 首个写失败（`flush()` 据此 reject）。 */
  private failure: Error | undefined;

  /**
   * @param path 回执 JSONL 路径（父目录按需创建）。
   */
  public constructor(path: string) {
    this.writer = new DurableJsonlAppender(path);
  }

  /**
   * 追加一条回执（一行 JSON）。
   * @param receipt 已签发的回执。
   * @returns 写入完成；IO 失败时 reject（并记下首个失败供 `flush()` 上报）。
   */
  public append(receipt: ActionReceipt): Promise<void> {
    const line = JSON.stringify(receipt);
    const run = this.tail.then(() => {
      this.writer.appendSync(line);
    });
    this.tail = run.catch((error: unknown) => {
      this.failure ??= error instanceof Error ? error : new Error(String(error));
    });
    return run;
  }

  /**
   * 等待已排队的写入完成。
   * @returns 队列清空；期间任一写入失败时 reject（首个失败）。
   * @throws Error 首个写失败（不静默：调用方据此决定告警/重试/拒交回执）。
   */
  public async flush(): Promise<void> {
    await this.tail;
    if (this.failure !== undefined) throw this.failure;
  }
}
