import type { ToolCall } from '../../tool/tool/toolCall.ts';

/** 写意图必须先于工具调用，重复调用不能重复记账。 */
export interface EffectJournalPort {
  begin(call: ToolCall, sessionId: string): string | undefined;
  hasResult(effectId: string): boolean;
  recordResult(effectId: string, ok: boolean, detail?: string): void;
  explain(toolCallId: string): string | undefined;
}
