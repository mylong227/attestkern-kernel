import type { StreamCallbacks } from '../../../contracts/ports/model/model.ts';
import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import type { SseEvent } from './sseParser.ts';
import { SseFrames } from './sseFrames.ts';
import type { ResponsesResponse } from './responsesTypes.ts';

/** 一个流内 function_call 项的参数累积槽位。 */
interface ResponsesStreamToolInput {
  /** 输出项 id（`item.id`，delta 事件用 `item_id` 对应）。 */
  readonly itemId: string | undefined;
  /** 工具调用 id（与后续 function_call_output 配对）。 */
  readonly callId: string | undefined;
  /** 工具名。 */
  readonly name: string | undefined;
  /** 已累积的参数 JSON 片段（随 delta 追加）。 */
  partial: string;
}

/**
 * Responses SSE 事件累积器：把 `response.*` 事件折叠为文本增量、工具参数增量与终态响应。
 *
 * 为什么单独成类：`ResponsesModel` 已贴近仓库「上帝类」门禁（方法数 / 类行数），而
 * 「流事件如何累积」与「请求如何构造、响应如何映射」是两件事。本类只持**一次流**的
 * 状态，由适配器在 `stream()` 内创建并逐帧喂入；终态响应交回适配器解析（续接锚点与
 * 用量映射仍归它），因此本类不感知请求、重试与守卫。
 *
 * 事件分派口径（2026-11-08 审计 P1-7）：Responses 官方流是「只有 data 行」的合法形态
 * （`event` 缺省为 `message`），故按 `event.event !== 'message'` ? event 名 : JSON 内
 * `type` 派生 kind；无法解析的 data 帧按 `SseFrames.parse` 同一口径抛结构化
 * `ModelCallError`（不可重试），而不是静默丢弃。
 */
export class ResponsesStreamAccumulator {
  private readonly callbacks: StreamCallbacks;
  private readonly text: string[] = [];
  /** 流内 function_call 项的工具参数累积（`onToolInput` 渐进渲染用；终态仍以 completed 为准）。 */
  private readonly toolInputs: ResponsesStreamToolInput[] = [];
  private completed: ResponsesResponse | undefined;

  /**
   * @param callbacks 流式回调集合：文本增量经 onText、工具参数增量经 onToolInput 推出。
   */
  public constructor(callbacks: StreamCallbacks) {
    this.callbacks = callbacks;
  }

  /**
   * 处理一帧 SSE 事件。
   *
   * 流中 `error` / `response.failed` 事件出现即中断流并上抛结构化错误
   * （2026-10-03 修，审计 D3：旧实现静默丢弃这类负载，半截输出被当成成功）；
   * overloaded/限流可重试。
   * @param event SSE 已分帧的事件（event 名与 data 负载）。
   * @returns 无返回值。
   * @throws ModelCallError 帧畸形，或流内错误事件（retryable 由 ModelHttpErrors 判定）。
   */
  public handle(event: SseEvent): void {
    if (event.data === '[DONE]') {
      return;
    }
    const json = ResponsesStreamAccumulator.parseFrame(event.data);
    const kind =
      event.event !== 'message'
        ? event.event
        : typeof json['type'] === 'string'
          ? (json['type'] as string)
          : event.event;
    if (kind === 'error' || kind === 'response.failed') {
      const err = json['error'];
      const info =
        typeof err === 'object' && err !== null
          ? (err as { code?: string; type?: string; message?: string })
          : undefined;
      throw ModelHttpErrors.streamError(
        'Responses',
        info?.code ?? info?.type ?? kind,
        info?.message ?? '',
      );
    }
    if (kind === 'response.output_text.delta') {
      const delta = ResponsesStreamAccumulator.deltaOf(json);
      if (delta !== '') {
        this.callbacks.onText(delta);
        this.text.push(delta);
      }
      return;
    }
    if (kind === 'response.output_item.added') {
      this.handleOutputItemAdded(json);
      return;
    }
    if (kind === 'response.function_call_arguments.delta') {
      this.handleFunctionArgumentsDelta(json);
      return;
    }
    if (kind === 'response.completed' || kind === 'response.incomplete') {
      const response = json['response'] as ResponsesResponse | undefined;
      if (response !== undefined) {
        this.completed = response;
      }
    }
  }

  /**
   * 已累积的文本增量。
   * @returns 按到达顺序直接拼接的文本；无增量时为空串。
   */
  public textOf(): string {
    return this.text.join('');
  }

  /**
   * 终态响应（`response.completed` / `response.incomplete` 的 `response` 负载）。
   * @returns 终态响应；EOF 前未出现终态事件时为 undefined。
   */
  public completedOf(): ResponsesResponse | undefined {
    return this.completed;
  }

  /**
   * 推送一次工具参数增量（首个 added 事件与后续 delta 共用同一口径）。
   * @param entry 目标工具参数累积槽位。
   * @returns 无返回值（调用方未提供 onToolInput 时为 no-op）。
   */
  private emitToolInput(entry: ResponsesStreamToolInput): void {
    this.callbacks.onToolInput?.({
      id: entry.callId ?? entry.itemId,
      name: entry.name,
      partialJson: entry.partial,
    });
  }

  /**
   * 提取增量文本。
   * @param json 已解析的事件 JSON 对象。
   * @returns 事件负载中的 delta 字符串；缺失或非字符串时为空串（调用方据此跳过空增量）。
   */
  private static deltaOf(json: Record<string, unknown>): string {
    const delta = json['delta'];
    return typeof delta === 'string' ? delta : '';
  }

  /**
   * 记录 `response.output_item.added` 里的 function_call 项并推送首个工具参数增量。
   * @param json 已解析的事件 JSON。
   * @returns 无返回值（非 function_call 项直接忽略）。
   */
  private handleOutputItemAdded(json: Record<string, unknown>): void {
    const item = ResponsesStreamAccumulator.recordOf(json['item']);
    if (item === undefined || item['type'] !== 'function_call') {
      return;
    }
    const entry: ResponsesStreamToolInput = {
      itemId: ResponsesStreamAccumulator.stringOf(item['id']),
      callId: ResponsesStreamAccumulator.stringOf(item['call_id']),
      name: ResponsesStreamAccumulator.stringOf(item['name']),
      partial: typeof item['arguments'] === 'string' ? (item['arguments'] as string) : '',
    };
    this.toolInputs.push(entry);
    this.emitToolInput(entry);
  }

  /**
   * 累积 `response.function_call_arguments.delta` 的参数片段并推送。
   * @param json 已解析的事件 JSON（`item_id` 定位；缺失时回退到最近一个 function_call 项）。
   * @returns 无返回值（无 delta 或无对应工具项时静默跳过）。
   */
  private handleFunctionArgumentsDelta(json: Record<string, unknown>): void {
    const delta = ResponsesStreamAccumulator.deltaOf(json);
    if (delta === '') {
      return;
    }
    const itemId = ResponsesStreamAccumulator.stringOf(json['item_id']);
    const matched =
      itemId === undefined ? undefined : this.toolInputs.find((entry) => entry.itemId === itemId);
    const entry = matched ?? this.toolInputs[this.toolInputs.length - 1];
    if (entry === undefined) {
      return;
    }
    entry.partial += delta;
    this.emitToolInput(entry);
  }

  /**
   * 解析一帧事件 data；非法 JSON / 非对象都抛结构化不可重试错误（fail-closed）。
   *
   * 旧实现 `parseEventJson` 静默返回 undefined 丢弃畸形帧，流会在缺帧的情况下「继续成功」；
   * 与 `SseFrames.parse` 的口径（2026-11-07 审计 P0）不一致。
   * @param data SSE 事件 data 负载。
   * @returns 解析后的 JSON 对象。
   * @throws ModelCallError data 不是合法 JSON 对象（retryable=false，消息截断到 200 字符）。
   */
  private static parseFrame(data: string): Record<string, unknown> {
    const parsed = SseFrames.parse(data, 'Responses');
    const record = ResponsesStreamAccumulator.recordOf(parsed);
    if (record === undefined) {
      throw new ModelCallError(
        KernelTexts.get('responsesModel.parseFrame.error.1', { arg0: String(data.slice(0, 200)) }),
        { retryable: false },
      );
    }
    return record;
  }

  /**
   * 把未知值窄化为普通对象（排除 null / 数组 / 标量）。
   * @param value 待窄化的值。
   * @returns 普通对象；不满足时 undefined。
   */
  private static recordOf(value: unknown): Record<string, unknown> | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  }

  /**
   * 把未知值窄化为非空字符串。
   * @param value 待窄化的值。
   * @returns 非空字符串；其它形态为 undefined。
   */
  private static stringOf(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
  }
}
