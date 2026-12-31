import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 同一存储内的在跑事件源条目：`owner` 是登记它的管理器实例（身份一致反注册用）。 */
export interface LiveEventSourceEntry {
  /** 返回该会话当前内存事件流的读取器。 */
  readonly source: () => readonly SessionEvent[];
  /** 登记方（CheckpointManager 实例）。 */
  readonly owner: object;
  readonly boundary?: () => FileSnapshot['turnBoundary'];
}
