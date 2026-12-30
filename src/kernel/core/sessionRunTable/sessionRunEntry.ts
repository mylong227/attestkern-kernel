import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { CancellationToken } from "../loop/cancellationToken.ts";
import type { EventPersister } from "../loop/eventPersister.ts";
import type { Session } from "../session/session.ts";
import type { ToolActivity } from '../session/toolActivity.ts';

/** 在跑会话的登记项（取消令牌、持久化器、回卷器、内存事件读取）。 */
export interface SessionRunEntry {
  readonly cancel: CancellationToken;
  readonly persister: EventPersister;
  readonly rewinder: (size: number) => Promise<void>;
  /** 本会话内存事实源的事件快照读取器（零副作用）。 */
  readonly events: () => readonly SessionEvent[];
  readonly toolActivity?: ToolActivity;
  /** 所属会话聚合（可选：旧调用点不传）。 */
  readonly session?: Session | undefined;
}
