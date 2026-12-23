import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { ReceiptChain } from "../../receipts/receiptChain.ts";
import { log } from "../../util/logger.ts";
import { AttestKernelSupport } from "../attestKernelSupport.ts";

export class ActionReceiptRecorder {
  /** callId（含会话前缀）→ 该调用的工具名与参数摘要。 */
  private readonly pending = new Map<
    string,
    { readonly toolName: string; readonly argsDigest: string }
  >();
  /** 串行追加队列（回执链要求全序，首个失败由回合收尾的 flush 传播）。 */
  private tail: Promise<void> = Promise.resolve();
  /** 首个追加/落盘失败（`flush()` 据此如实 reject，避免「内存有、盘上没有」静默）。 */
  private failure: Error | undefined;
  /** 待配对上限：异常情况下（只落 tool_call 不落 result）不让 map 无界增长。 */
  private static readonly MAX_PENDING = 2_000;

  /**
   * @param chain 回执链。
   * @param toolCalls 是否自动为工具调用记回执。
   * @param persist 可选持久化回调。
   */
  public constructor(
    private readonly chain: ReceiptChain,
    private readonly toolCalls: boolean,
    private readonly persist?: ((receipt: ActionReceipt) => Promise<void>) | undefined,
  ) {}

  /**
   * 观察一条会话事件。
   * @param event 事件（来自 SessionRecorder 的同步广播）。
   * @returns 无返回值。
   */
  public observe(event: SessionEvent): void {
    if (!this.toolCalls) return;
    if (event.type === 'tool_call') {
      this.rememberCall(event);
      return;
    }
    if (event.type !== 'tool_result') return;
    const payload = AttestKernelSupport.asRecord(event.payload);
    const callId = AttestKernelSupport.stringOf(payload['callId']);
    if (callId === undefined) return;
    const key = `${event.sessionId}\u0000${callId}`;
    const call = this.pending.get(key);
    if (call === undefined) return;
    this.pending.delete(key);
    const ok = payload['ok'] === true;
    this.enqueue(event.sessionId, {
      toolName: call.toolName,
      argsDigest: call.argsDigest,
      ok,
    });
  }

  /**
   * 等待队列落链。
   * @returns 队列清空；期间任一追加/落盘失败时 reject（首个失败）。
   */
  public async flush(): Promise<void> {
    await this.tail;
    if (this.failure !== undefined) throw this.failure;
  }

  /**
   * 记下工具调用的参数摘要。
   * @param event `tool_call` 事件。
   * @returns 无返回值。
   */
  private rememberCall(event: SessionEvent): void {
    const payload = AttestKernelSupport.asRecord(event.payload);
    const callId = AttestKernelSupport.stringOf(payload['callId']);
    const toolName = AttestKernelSupport.stringOf(payload['name']);
    if (callId === undefined || toolName === undefined) return;
    if (this.pending.size >= ActionReceiptRecorder.MAX_PENDING) {
      // 有界淘汰最旧的 10%，并留下可观测告警（不整表清空、不静默丢配对信息）。
      const drop = Math.max(1, Math.ceil(ActionReceiptRecorder.MAX_PENDING / 10));
      let removed = 0;
      for (const key of this.pending.keys()) {
        if (removed >= drop) break;
        this.pending.delete(key);
        removed += 1;
      }
      log.warn('receipt.pending.overflow', {
        dropped: removed,
        size: this.pending.size,
        max: ActionReceiptRecorder.MAX_PENDING,
      });
    }
    this.pending.set(`${event.sessionId}\u0000${callId}`, {
      toolName,
      argsDigest: AttestKernelSupport.digestOf(payload['args']),
    });
  }

  /**
   * 串行追加一条**工具调用**回执；失败只告警（审计面不阻断执行面）。
   *
   * 本类只记录工具调用（`kind: 'tool_call'`）——动作形状在入口处收窄，
   * 故日志不必再对动作种类分支。
   * @param sessionId 会话 id。
   * @param call 工具名 / 参数摘要 / 结果。
   * @returns 无返回值。
   */
  private enqueue(
    sessionId: string,
    call: { readonly toolName: string; readonly argsDigest: string; readonly ok: boolean },
  ): void {
    this.tail = this.tail.then(async () => {
      try {
        const receipt = await this.chain.append({
          sessionId,
          action: {
            kind: 'tool_call',
            toolName: call.toolName,
            argsDigest: call.argsDigest,
            ok: call.ok,
          },
        });
        if (this.persist !== undefined) {
          await this.persist(receipt);
        }
      } catch (error) {
        this.failure ??= error instanceof Error ? error : new Error(String(error));
        log.warn('embed.receipts.append_failed', {
          toolName: call.toolName,
          error: AttestKernelSupport.messageOf(error),
        });
      }
    });
  }
}
