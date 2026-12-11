import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 单个运行输入（构建图用）。 */
export interface ExecutionGraphRun {
  readonly events: readonly SessionEvent[];
  readonly sessionId?: string | undefined;
  readonly receipt?:
    | { readonly issuerId: string; readonly receiptCount: number; readonly tailHash: string }
    | undefined;
}
