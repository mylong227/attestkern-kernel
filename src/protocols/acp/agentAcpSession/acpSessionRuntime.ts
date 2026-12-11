import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { AcpRunResult } from "./acpRunResult.ts";

/** 会话运行时的最小契约（服务端只依赖它，测试可注入替身）。 */
export interface AcpSessionRuntime {
  /**
   * 跑一轮用户提示。
   * @param prompt 用户文本（内容块中的文本已由服务端拼接）。
   * @returns 本轮结果。
   */
  run(prompt: string): Promise<AcpRunResult>;
  /**
   * 读取会话历史（session/load 回放用）。
   * @returns 会话事件（按时间顺序）。
   */
  load(): Promise<readonly SessionEvent[]>;
  /** 取消正在进行的回合（session/cancel）。 */
  cancel(): void;
  /**
   * 可选：释放实现侧资源（session/close 在 cancel 之后调用）。
   *
   * 无资源可释放的实现可以不提供；服务端无论如何都会清空 mapper 并把会话移出活跃表。
   */
  dispose?(): void;
}
