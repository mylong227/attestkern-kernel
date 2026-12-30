import type { ToolCall } from '../../tool/tool/toolCall.ts';

/** 写意图必须先于工具调用，重复调用不能重复记账。 */
export interface EffectJournalPort {
  /** 同一身份的旧意图与已发出但未确认的同一操作均不可重新派发。 */
  dispatchStatus(call: ToolCall, sessionId: string): 'fresh' | 'pending' | 'completed' | 'conflict';
  pending(sessionId: string): readonly { readonly tool: string; readonly callId: string; readonly digest: string }[];
  begin(call: ToolCall, sessionId: string): string | undefined;
  hasResult(effectId: string): boolean;
  recordResult(effectId: string, ok: boolean, detail?: string): void;
  closeSuspended(sessionId: string, callId: string, successor: string): void;
  explain(toolCallId: string): string | undefined;
}
