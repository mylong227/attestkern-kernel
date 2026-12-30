/**
 * 回合中 steering 队列（2026-10-29，A8；2026-10-31 扩展为多模态队列项）。
 *
 * 只做「按会话入队/出队」，不写事件流——消费点必须在**步边界**（TurnRunner 下一步开始前），
 * 否则会插进 `assistant(tool_calls) <-> tool` 中间触发上游 400。
 *
 * 2026-10-31（插话模式）：队列项从「一段文本」升级为**与首条用户消息同构的载荷**
 * （文本 + images + files）。用户在任务进行中补发的图片 / 视频 / GIF / 文件 / 链接
 * 不再被丢弃：它们与文本一起在步边界作为一条完整的 user 消息注入，模型看到的内容
 * 与「正常发送」一致。
 */

import type { SteeringItem } from "./steeringQueue/steeringItem.ts";
import { createHash } from 'node:crypto';
import type { SteeringRequest } from '../../../contracts/ports/runtime/agent/steeringRequest.ts';
import type { SteeringReceipt } from '../../../contracts/ports/runtime/agent/steeringReceipt.ts';
import { Jcs } from '../../../foundation/jcs.ts';
export type { SteeringItem } from "./steeringQueue/steeringItem.ts";

/**
 * 回合中 steering 队列。
 *
 * 语义保持 A8 的两条硬约束：
 * 1. **按会话隔离**（并发回合互不串话）；
 * 2. **只入队，不即时注入**（消费点由 TurnRunner 在步边界调用 `take`）。
 */
export class SteeringQueue {
  /**
   * 单会话待注入上限（2026-11-10 内存审计）。
   *
   * 队列项可携带图片/文件附件（base64 或整段正文），而旧实现只在 `take` 抽空时删键——
   * 对已结束/未在跑的会话 enqueue 会永久驻留。上限 + 回合收尾显式 `clear` 双保险；
   * 超限返回 false（调用方据此提示用户，不静默丢）。
   */
  public static readonly MAX_PENDING_PER_SESSION = 64;

  /** 每会话待注入项（插入序）。 */
  private readonly queues = new Map<string, SteeringItem[]>();
  private readonly turns = new Map<string, {
    readonly id: string;
    readonly signal: AbortSignal;
    readonly messages: Map<string, {
      readonly digest: string; readonly receipt: SteeringReceipt;
      readonly finish: (value: Awaited<SteeringReceipt['completion']>) => void;
    }>;
  }>();

  /** 生命周期与 Agent 打开的回合一致，回合结束释放所有幂等键。 */
  public begin(sessionId: string, turnId: string, signal: AbortSignal): void {
    this.turns.set(sessionId, { id: turnId, signal, messages: new Map() });
  }

  public activeTurnId(sessionId: string): string | undefined {
    const turn = this.turns.get(sessionId);
    return turn?.signal.aborted ? undefined : turn?.id;
  }

  /** 同一消息只排队一次，重传取同一收据。去重表只保留摘要和收据，不保留附件。 */
  public submit(sessionId: string, request: SteeringRequest): SteeringReceipt {
    const { messageId, turnId, text, files, images } = request;
    const identity = { sessionId, turnId, messageId };
    const decline = (status: 'full' | 'ended' | 'rejected'): SteeringReceipt =>
      ({ ...identity, status, completion: Promise.resolve({ status }) });
    const turn = this.turns.get(sessionId);
    if (!turn || turn.signal.aborted) return decline('ended');
    if (turn.id !== turnId || typeof messageId !== 'string' || !messageId.trim() || messageId.length > 512 ||
        typeof text !== 'string' || !SteeringQueue.validAttachments(request) || !SteeringQueue.hasContent(request)) {
      return decline('rejected');
    }
    const digest = createHash('sha256').update(Jcs.serialize({ text, files: files ?? [], images: images ?? [] })).digest('hex');
    const previous = turn.messages.get(messageId);
    if (previous) return previous.digest === digest ? previous.receipt : decline('rejected');
    // 已消费的编号不能淘汰后再次执行。每回合共用同一个容量上限，重复请求仍返回原收据。
    if (turn.messages.size >= SteeringQueue.MAX_PENDING_PER_SESSION) return decline('full');
    const pending = Promise.withResolvers<Awaited<SteeringReceipt['completion']>>();
    const receipt: SteeringReceipt = { ...identity, status: 'queued', completion: pending.promise };
    const accepted = this.enqueue(sessionId, {
      ...structuredClone({ text, files, images }),
      receipt: {
        messageId, turnId,
        recorded: event => pending.resolve(event?.seq === undefined ? { status: 'unknown' }
          : { status: 'applied', eventId: event.id, seq: event.seq }),
      },
    });
    if (!accepted) return decline('full');
    turn.messages.set(messageId, { digest, receipt, finish: pending.resolve });
    return receipt;
  }

  private static validAttachments(item: SteeringRequest): boolean {
    const valid = (part: { url?: string; data?: string }): boolean =>
      Boolean(part && ((typeof part.url === 'string' && part.url && part.data === undefined) ||
        (typeof part.data === 'string' && part.data && part.url === undefined)));
    return (item.images === undefined || (Array.isArray(item.images) && item.images.every(valid))) &&
      (item.files === undefined || (Array.isArray(item.files) && item.files.every(file =>
        valid(file) && typeof file.name === 'string' && typeof file.mediaType === 'string' && file.path === undefined)));
  }

  /**
   * 入队一条 steering。
   * @param sessionId 目标会话。
   * @param item 追加内容（文本 + 可选附件）；文本与附件同时为空时忽略。
   * @returns 是否入队（无内容或队列已满时为 false）。
   */
  public enqueue(sessionId: string, item: SteeringItem | string): boolean {
    const normalized = typeof item === 'string' ? { text: item } : item;
    if (!SteeringQueue.hasContent(normalized)) return false;
    const queue = this.queues.get(sessionId) ?? [];
    if (queue.length >= SteeringQueue.MAX_PENDING_PER_SESSION) return false;
    queue.push(normalized);
    this.queues.set(sessionId, queue);
    return true;
  }

  /**
   * 取走一条 steering。
   * @param sessionId 会话。
   * @returns 队列项；队列空时 undefined。
   */
  public take(sessionId: string): SteeringItem | undefined {
    const queue = this.queues.get(sessionId);
    const next = queue?.shift();
    if (queue !== undefined && queue.length === 0) this.queues.delete(sessionId);
    return next;
  }

  /**
   * 待注入条数（观测/测试用）。
   * @param sessionId 会话。
   * @returns 条数。
   */
  public size(sessionId: string): number {
    return this.queues.get(sessionId)?.length ?? 0;
  }

  /**
   * 清空某会话的待注入项（会话删除 / 用户停止后由调用方按需调用）。
   * @param sessionId 会话。
   * @returns 被清掉的条数。
   */
  public clear(sessionId: string): number {
    const turn = this.turns.get(sessionId);
    if (turn) {
      this.turns.delete(sessionId);
      for (const item of turn.messages.values()) item.finish({ status: turn.signal.aborted ? 'cancelled' : 'ended' });
    }
    const queue = this.queues.get(sessionId);
    if (queue === undefined) return 0;
    this.queues.delete(sessionId);
    return queue.length;
  }

  /**
   * 队列项是否有可注入内容（纯文本或任一附件）。
   * @param item 队列项。
   * @returns 有内容为 true。
   */
  private static hasContent(item: SteeringItem): boolean {
    if (item.text.trim() !== '') return true;
    return (item.images?.length ?? 0) + (item.files?.length ?? 0) > 0;
  }
}
