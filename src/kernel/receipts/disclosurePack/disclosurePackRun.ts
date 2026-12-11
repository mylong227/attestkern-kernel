import type { ExecutionCertificate } from "../../../contracts/ports/receipts/executionCertificate.ts";
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 单个会话输入：全量事件流（证明源，**不**整体出包）+ 披露下标。 */
export interface DisclosurePackRun {
  /** 该会话的完整事件流（用于计算包含证明；包内只出现选中子集）。 */
  readonly events: readonly SessionEvent[];
  /** 要披露的事件下标（0 起；构建时升序去重）。 */
  readonly indices: readonly number[];
  /** 复用已构造证书（缺省按 events 重建；带全局回执链时绑定其当前尾）。 */
  readonly certificate?: ExecutionCertificate | undefined;
}
