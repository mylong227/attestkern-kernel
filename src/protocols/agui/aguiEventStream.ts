import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { StepCancellation } from '../../foundation/stepCancellation.ts';
import { CancellationClassifier } from '../../foundation/cancellationClassifier.ts';
import { AgUiEventMapper } from './aguiEventMapper.ts';
import type { AgUiEventStreamOptions } from "./aguiEventStream/agUiEventStreamOptions.ts";
import type { AgUiEvent } from './aguiProtocol/agUiEvent.ts';
export type { AgUiEventStreamOptions } from "./aguiEventStream/agUiEventStreamOptions.ts";

/**
 * 把 AttestKernel 会话事件流包装为**完整 AG-UI 事件流**（RUN_STARTED → … → RUN_FINISHED / RUN_ERROR）。
 *
 * 顺序约定：RUN_STARTED 之后先发可选的 `MESSAGES_SNAPSHOT`（仅当调用方提供非空历史消息），
 * 再逐条发映射事件；工具/子代理事件额外产出 `ACTIVITY_*`（与 `map` 分离，不改既有序列）。
 *
 * 取消约定：AG-UI 没有独立的取消事件，本适配层用 `RUN_ERROR { code: 'CANCELLED' }` 收尾，
 * 与「run 未完成」的语义一致，前端可按 code 区分真实错误与用户取消。
 */
export class AgUiEventStream {
  /** 单 run 映射器（含状态与最终文本累积）。 */
  private readonly mapper: AgUiEventMapper;
  /** run 开始/恢复时的历史消息（可缺省）。 */
  private readonly messages: readonly unknown[] | undefined;
  /** 前端传入的初始状态（可缺省）。 */
  private readonly initialState: Readonly<Record<string, unknown>> | undefined;

  /**
   * @param options 线程 / run 标识、可选历史消息与初始状态。
   */
  public constructor(options: AgUiEventStreamOptions) {
    this.mapper = new AgUiEventMapper(options);
    this.messages = options.messages;
    this.initialState = options.initialState;
  }

  /**
   * 逐条产出 AG-UI 事件（异步生成器）。
   * @param events 源会话事件流（Agent 运行器产出）。
   * @param signal 取消信号（中止挂起的读取并以 RUN_ERROR/CANCELLED 收尾）。
   * @returns AG-UI 事件异步迭代器。
   */
  public async *run(
    events: AsyncIterable<SessionEvent>,
    signal?: AbortSignal,
  ): AsyncIterableIterator<AgUiEvent> {
    yield this.mapper.runStarted();
    // 2026-10-29：STEP 事件此前只在协议里声明、从不产生；这里以一次 run 为粗粒度 step，
    // 保证 STARTED/FINISHED 严格成对（取消/错误路径也先 FINISHED 再 RUN_ERROR）。
    yield this.mapper.step('started', 'run');
    let terminal: AgUiEvent;
    try {
      StepCancellation.throwIfCancelled(signal);
      for (const snapshot of this.mapper.messagesSnapshot(this.messages)) yield snapshot;
      if (this.initialState !== undefined) {
        for (const stateEvent of this.mapper.initialState(this.initialState)) yield stateEvent;
      }
      for await (const event of this.read(events, signal)) {
        for (const mapped of this.mapper.map(event)) yield mapped;
        for (const activity of this.mapper.activities(event)) yield activity;
      }
      StepCancellation.throwIfCancelled(signal);
      terminal = this.mapper.runFinished();
    } catch (error) {
      terminal = this.mapper.runError(
        error instanceof Error ? error.message : String(error),
        CancellationClassifier.isCancelled(error, signal) ? 'CANCELLED' : 'RUN_ERROR',
      );
    }
    const interrupted = this.mapper.interruptTools();
    yield* interrupted;
    yield this.mapper.step('finished', 'run');
    yield interrupted.length && terminal.type === 'RUN_FINISHED'
      ? this.mapper.runError('事件源结束时未收到工具结果', 'RUN_ERROR')
      : terminal;
  }

  /** 先结束读取再生成唯一终态。不合作的事件源仍须自行响应 signal 释放底层资源。 */
  private async *read(events: AsyncIterable<SessionEvent>, signal?: AbortSignal): AsyncGenerator<SessionEvent> {
    const iterator = events[Symbol.asyncIterator]();
    let exhausted = false;
    try {
      while (!exhausted) {
        StepCancellation.throwIfCancelled(signal);
        // 源可能在 next 内同步取消并给出具体失败原因。已就绪的读取错误优先于通用取消文案。
        const reading = iterator.next();
        const next = await Promise.race([reading, StepCancellation.wait(reading, signal)]);
        StepCancellation.throwIfCancelled(signal);
        if (next.done) exhausted = true;
        else yield next.value;
      }
    } finally {
      if (!exhausted && iterator.return) {
        const cleanup = iterator.return();
        if (signal?.aborted) void Promise.allSettled([cleanup]);
        else await StepCancellation.wait(cleanup, signal);
      }
    }
  }
}
