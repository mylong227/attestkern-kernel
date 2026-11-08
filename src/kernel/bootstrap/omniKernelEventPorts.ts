import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type { ReceiptAppendRequest } from '../../contracts/ports/receipts/receiptChainPort.ts';
import type { ReceiptChain } from '../receipts/receiptChain.ts';
import { log } from '../util/logger.ts';
import { OmniKernelSupport } from './omniKernelSupport.ts';

/**
 * 回执观察者：`tool_call` 记参数摘要，`tool_result` 落对应的签名回执。
 *
 * 为什么用事件流而不是改主循环：事件是**已经过门禁与执行**的事实源（被拒的工具也有配对
 * 事件），观察者不需要知道门禁/沙箱/并行的任何细节；主循环因此零改动、零分支。
 */
export class ActionReceiptRecorder {
  /** callId（含会话前缀）→ 该调用的工具名与参数摘要。 */
  private readonly pending = new Map<
    string,
    { readonly toolName: string; readonly argsDigest: string }
  >();
  /** 串行追加队列（回执链要求全序；失败只告警，绝不打断回合）。 */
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
    const payload = OmniKernelSupport.asRecord(event.payload);
    const callId = OmniKernelSupport.stringOf(payload['callId']);
    if (callId === undefined) return;
    const key = `${event.sessionId}\u0000${callId}`;
    const call = this.pending.get(key);
    if (call === undefined) return;
    this.pending.delete(key);
    const ok = payload['ok'] === true;
    this.enqueue({
      sessionId: event.sessionId,
      action: {
        kind: 'tool_call',
        toolName: call.toolName,
        argsDigest: call.argsDigest,
        ok,
      },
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
    const payload = OmniKernelSupport.asRecord(event.payload);
    const callId = OmniKernelSupport.stringOf(payload['callId']);
    const toolName = OmniKernelSupport.stringOf(payload['name']);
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
      argsDigest: OmniKernelSupport.digestOf(payload['args']),
    });
  }

  /**
   * 串行追加一条回执；失败只告警（审计面不阻断执行面）。
   * @param request 追加请求。
   * @returns 无返回值。
   */
  private enqueue(request: ReceiptAppendRequest): void {
    this.tail = this.tail.then(async () => {
      try {
        const receipt = await this.chain.append(request);
        if (this.persist !== undefined) {
          await this.persist(receipt);
        }
      } catch (error) {
        this.failure ??= error instanceof Error ? error : new Error(String(error));
        log.warn('embed.receipts.append_failed', {
          toolName:
            request.action.kind === 'tool_call' ? request.action.toolName : request.action.kind,
          error: OmniKernelSupport.messageOf(error),
        });
      }
    });
  }
}

/** 事件端口装饰器：先观察、再转发（观察者异常不影响主流程）。 */
export class ReceiptObservingEventPort implements EventPort {
  public readonly name: string;

  /**
   * @param inner 被装饰的事件端口。
   * @param recorder 回执观察者。
   */
  public constructor(
    private readonly inner: EventPort,
    private readonly recorder: ActionReceiptRecorder,
  ) {
    this.name = `receipts:${inner.name}`;
  }

  /**
   * 观察后转发事件。
   * @param event 会话事件。
   * @returns 无返回值。
   */
  public emit(event: SessionEvent): void {
    try {
      this.recorder.observe(event);
    } catch (error) {
      log.warn('embed.receipts.observe_failed', {
        error: OmniKernelSupport.messageOf(error),
      });
    }
    this.inner.emit(event);
  }

  /**
   * 先等回执队列落链，再 flush 内层端口。
   * @returns 无返回值。
   */
  public async flush(): Promise<void> {
    await this.recorder.flush();
    await this.inner.flush?.();
  }
}

/** 事件端口扇出：按注册顺序转发，单个端口异常不影响其余端口。 */
export class TeeEventPort implements EventPort {
  public readonly name = 'tee';

  /**
   * @param ports 下游事件端口（按注册顺序转发）。
   */
  public constructor(private readonly ports: readonly EventPort[]) {}

  /**
   * 逐端口转发；单端口异常只告警。
   * @param event 会话事件。
   * @returns 无返回值。
   */
  public emit(event: SessionEvent): void {
    for (const port of this.ports) {
      try {
        port.emit(event);
      } catch (error) {
        log.warn('embed.events.emit_failed', {
          port: port.name,
          error: OmniKernelSupport.messageOf(error),
        });
      }
    }
  }

  /**
   * 逐端口 flush；单端口异常只告警。
   * @returns 无返回值。
   */
  public async flush(): Promise<void> {
    for (const port of this.ports) {
      try {
        await port.flush?.();
      } catch (error) {
        log.warn('embed.events.flush_failed', {
          port: port.name,
          error: OmniKernelSupport.messageOf(error),
        });
      }
    }
  }
}
