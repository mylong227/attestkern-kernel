import type { PlanDraft } from './planDraft.ts';
import type { PlanState } from './planState.ts';

/**
 * 计划端口：**会话级**计划态的统一插口。
 *
 * 2026-12-12 CR5（U20-2）：所有方法都带可选 `sessionId`——实现必须按会话分区，
 * 缺省（不传）时归入 `'default'` 会话以保持旧调用方兼容。进程级单例会带来两个真实后果：
 * 兄弟会话共享 `approved`（写类门禁跨会话失效），子代理能把父会话的计划打回 drafting。
 */
export interface PlanPort {
  readonly name: string;
  /** 写入/更新计划草稿（重新起草会回到 drafting，需再次呈现审批）。 */
  write(draft: PlanDraft, sessionId?: string): void;
  /** 标记计划已呈现给用户（等待审批）。 */
  present(sessionId?: string): void;
  /** 记录审批结论。 */
  decide(decision: 'approve' | 'reject', sessionId?: string): void;
  /** 取指定会话的计划态（未写计划前为 null）。 */
  get(sessionId?: string): PlanState | null;
}
