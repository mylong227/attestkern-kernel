import type { PlanDraft } from '../../../contracts/ports/runtime/plan/planDraft.ts';
import type { PlanPort } from '../../../contracts/ports/runtime/plan/planPort.ts';
import type { PlanState } from '../../../contracts/ports/runtime/plan/planState.ts';
import type { PlanStep } from '../../../contracts/ports/runtime/plan/planStep.ts';

/**
 * 内存计划端口：**会话级**计划态，生命周期 drafting→presented→approved/rejected。
 *
 * 2026-12-12 CR5（U20-2）：状态按 `sessionId` 分区。此前是单一 `state` 字段（自称「会话级」），
 * 一个 Runtime 服务多会话 ⇒ 兄弟会话共享 approve（写类门禁跨会话失效），子代理还能把父计划
 * 打回 drafting。不传 sessionId 的旧调用方归入 {@link MemoryPlan.DEFAULT_SESSION}。
 */
export class MemoryPlan implements PlanPort {
  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'memory'）。 */
  public readonly name = 'memory';
  /** 缺省会话键（兼容不传 sessionId 的旧调用方）。 */
  public static readonly DEFAULT_SESSION = 'default';
  /** 会话 → 计划态（未起草的会话无键）。 */
  private readonly states = new Map<string, PlanState>();

  /**
   * 起草计划：以草稿重置该会话的计划态回 drafting（改写已批准计划需重新呈现审批）。
   *
   * **例外（2026-09-26 审计 F14）**：若计划已 `approved` 且本次草稿的**步骤集合逐字未变**
   * （只有 `status` 回填等差异），则**保持 approved**，不回落 drafting。
   * 步骤集合变化（增删/改写描述）仍按原语义回落 drafting 并要求重新审批。
   * @param draft 计划草稿（标题与步骤列表；内部拷贝步骤数组防外部突变）。
   * @param sessionId 会话 id（可选；缺省归入 default 会话）。
   * @returns 无返回值。
   */
  public write(draft: PlanDraft, sessionId?: string): void {
    const key = MemoryPlan.keyOf(sessionId);
    const current = this.states.get(key);
    const keepApproved =
      current?.status === 'approved' && MemoryPlan.sameStepSet(current.steps, draft.steps);
    this.states.set(key, {
      title: draft.title,
      steps: draft.steps.slice(),
      status: keepApproved ? 'approved' : 'drafting',
      ...(keepApproved && current?.presentedAt !== undefined
        ? { presentedAt: current.presentedAt }
        : {}),
    });
  }

  /**
   * 两组步骤是否**同一集合**（数量、顺序与描述逐字相同；`status` 不参与比较）。
   * @param before 原步骤列表。
   * @param after 新步骤列表。
   * @returns 集合相同时为 true。
   */
  private static sameStepSet(before: readonly PlanStep[], after: readonly PlanStep[]): boolean {
    if (before.length !== after.length) {
      return false;
    }
    for (let i = 0; i < before.length; i += 1) {
      if (before[i]?.description !== after[i]?.description) {
        return false;
      }
    }
    return true;
  }

  /** 将计划呈现给用户：状态置为 presented 并记录呈现时间戳（无状态则空操作）。
   * @param sessionId 会话 id（可选）。
   * @returns 无返回值。
   */
  public present(sessionId?: string): void {
    const key = MemoryPlan.keyOf(sessionId);
    const current = this.states.get(key);
    if (current === undefined) {
      return;
    }
    this.states.set(key, {
      ...current,
      status: 'presented',
      presentedAt: new Date().toISOString(),
    });
  }

  /** 审批决策：approve→approved、reject→rejected；无计划态则空操作。
   * @param decision 审批结论（approve 或 reject）。
   * @param sessionId 会话 id（可选）。
   * @returns 无返回值。
   */
  public decide(decision: 'approve' | 'reject', sessionId?: string): void {
    const key = MemoryPlan.keyOf(sessionId);
    const current = this.states.get(key);
    if (current === undefined) {
      return;
    }
    this.states.set(key, { ...current, status: decision === 'approve' ? 'approved' : 'rejected' });
  }

  /** 返回指定会话的计划态（未起草则为 null）。
   * @param sessionId 会话 id（可选）。
   * @returns 当前计划态对象（标题/步骤/状态/呈现时间）；从未起草时为 null。
   */
  public get(sessionId?: string): PlanState | null {
    return this.states.get(MemoryPlan.keyOf(sessionId)) ?? null;
  }

  /**
   * 会话键归一（空串/缺省 → default）。
   * @param sessionId 调用方给的会话 id。
   * @returns 内部键。
   */
  private static keyOf(sessionId?: string): string {
    return sessionId === undefined || sessionId === '' ? MemoryPlan.DEFAULT_SESSION : sessionId;
  }
}
