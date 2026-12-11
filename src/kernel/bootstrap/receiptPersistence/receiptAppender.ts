import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";

/**
 * 回执追加器：串行 append 到 JSONL，确保链序与文件行序一致。
 *
 * 写失败只 reject 当前 append（由调用方告警），队列本身继续——不让一次磁盘抖动
 * 把后续可恢复的写入全部毒死；但缺失行会让下次启动 `adopt`/复核红灯（不静默）。
 */
export class ReceiptAppender {
  private tail: Promise<void> = Promise.resolve();
  private directoryReady = false;

  public constructor(private readonly path: string) {}

  /**
   * 追加一条回执（一行 JSON）。
   * @param receipt 已签发的回执。
   * @returns 写入完成；IO 失败时 reject。
   */
  public append(receipt: ActionReceipt): Promise<void> {
    const line = `${JSON.stringify(receipt)}\n`;
    const run = this.tail.then(async () => {
      if (!this.directoryReady) {
        await mkdir(dirname(this.path), { recursive: true });
        this.directoryReady = true;
      }
      await appendFile(this.path, line, { encoding: 'utf8', mode: 0o600 });
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * 等待已排队的写入完成。
   * @returns 队列清空；单个写入失败已在 append 的 reject 中体现。
   */
  public flush(): Promise<void> {
    return this.tail;
  }
}
