
import type { SessionSummary } from "./sessionSummaryBuilder/sessionSummary.ts";
export type { SessionSummary } from "./sessionSummaryBuilder/sessionSummary.ts";
export type { SummaryEvent } from "./sessionSummaryBuilder/summaryEvent.ts";

import type { SummaryEvent } from "./sessionSummaryBuilder/summaryEvent.ts";

/** 判定「用户离开」的最小间隔：5 分钟（与 tools/sessionTelemetry.mjs 同口径）。 */
const IDLE_GAP_MS = 5 * 60 * 1000;

/**
 * 摘要构建器：逐事件喂入，最后 `build()`。
 *
 * 之所以用可变累加器而不是纯函数：列表侧是**逐行流式解析**，不把整份事件数组留在内存；
 * 落盘侧已持有完整事件数组，直接循环喂入即可。两条路径共用同一段判定。
 */
export class SessionSummaryBuilder {
  /** 最近一次 `session_meta` 的归属工作区（没有 meta 的老存档保持 undefined）。 */
  private workspace: string | undefined;
  /** 最近一次 `model` 事件上报的模型名（会话从未带 model 时为 undefined）。 */
  private model: string | undefined;
  /** 会话标签：自定义标题优先，否则首条用户消息前 80 字。 */
  private label = '';
  /** 已累计的用户回合数。 */
  private turns = 0;
  /** 已见到的最后一条事件时间戳（ISO 串；尚无事件为空串）。 */
  private updatedAt = '';
  /** 是否出现过 mock 演示会话特征（`model=mock` / 演示标记）。 */
  private mock = false;
  /** 首条事件的时间（epoch ms；用于 activeMs 的起点，尚无事件为 null）。 */
  private firstTs: number | null = null;
  /** 上一条事件的时间（epoch ms；供空闲间隔判定，尚无事件为 null）。 */
  private prevTs: number | null = null;
  /** 累计剔除的空闲毫秒数（从 activeMs 里扣）。 */
  private idleMs = 0;
  /** 被剔除的空闲间隔个数。 */
  private idleGaps = 0;

  /**
   * 吃进一条事件。
   * @param event 已解析的会话事件（最小形状）。
   * @returns 无返回值。
   */
  public add(event: SummaryEvent): void {
    const payload =
      event.payload !== null && typeof event.payload === 'object'
        ? (event.payload as Record<string, unknown>)
        : undefined;
    if (event.type === 'session_meta') {
      if (typeof payload?.['workspace'] === 'string') {
        this.workspace = payload['workspace'];
      }
      if (typeof payload?.['model'] === 'string') {
        this.model = payload['model'];
        if (this.model === 'mock') this.mock = true;
      }
    } else if (event.type === 'user') {
      if (this.label === '') {
        const content = payload?.['content'];
        if (typeof content === 'string') this.label = content.slice(0, 80);
      }
      this.turns += 1;
    } else if (event.type === 'tool_call') {
      const callId = payload?.['callId'];
      if (typeof callId === 'string' && callId.startsWith('mock_call_')) this.mock = true;
    } else if (event.type === 'assistant') {
      const content = payload?.['content'];
      if (typeof content === 'string' && content.includes(`模拟模型适配器输出`)) {
        this.mock = true;
      }
    } else if (event.type === 'model' && this.model === undefined) {
      const name = payload?.['model'];
      if (typeof name === 'string') {
        this.model = name;
        if (name === 'mock') this.mock = true;
      }
    }
    if (typeof event.timestamp === 'string') {
      this.updatedAt = event.timestamp;
      const ts = Date.parse(event.timestamp);
      if (Number.isFinite(ts)) {
        if (this.firstTs === null) this.firstTs = ts;
        if (this.prevTs !== null) {
          const gap = ts - this.prevTs;
          // 空闲 = 长间隔且间隔之后是用户消息（人离开后再回来）；模型生成延迟不算空闲。
          if (gap > IDLE_GAP_MS && event.type === 'user') {
            this.idleMs += gap;
            this.idleGaps += 1;
          }
        }
        this.prevTs = ts;
      }
    }
  }

  /**
   * 产出摘要。
   * @returns 会话摘要。
   */
  public build(): SessionSummary {
    const spanMs =
      this.firstTs === null || this.prevTs === null ? 0 : Math.max(0, this.prevTs - this.firstTs);
    return {
      ...(this.workspace !== undefined ? { workspace: this.workspace } : {}),
      ...(this.model !== undefined ? { model: this.model } : {}),
      mock: this.mock,
      label: this.label,
      turns: this.turns,
      updatedAt: this.updatedAt,
      activeMs: Math.max(0, spanMs - this.idleMs),
      idleGaps: this.idleGaps,
    };
  }

  /**
   * 从完整事件数组构建摘要。
   * @param events 会话事件（按文件顺序）。
   * @returns 会话摘要。
   */
  public static fromEvents(events: readonly SummaryEvent[]): SessionSummary {
    const builder = new SessionSummaryBuilder();
    for (const event of events) builder.add(event);
    return builder.build();
  }
}
