import type { Skill } from '../../contracts/ports/skill/skill.ts';
import type { SkillPreapprovalPort } from '../../contracts/ports/security/skillPreapprovalPort.ts';

/**
 * 技能预授权台账（R7 / SEP-2640 `allowed-tools` 的单一实现）。
 *
 * ## 输入
 *
 * 每回合注入的技能（`SessionInjector` 已经按 prompt 完成相关性选择）——本类**不做选择**，
 * 只回答「该会话内这个工具是否被受信技能预授权」。
 *
 * ## 三条硬规则
 *
 * 1. **只认受信档**：`trust === 'workspace'` 的技能声明**一律忽略**。工作区 `SKILL.md`
 *    是模型可写内容，允许它声明免审批等于用「写文件」换取「任意命令执行」。
 * 2. **预授权只替代人工审批**：角色 / 计划态 / 沙箱裁决在门禁链上照常执行（调用点顺序保证）。
 * 3. **按会话隔离**：同一 runtime 内并发会话不得互相预授权；未登记的会话恒 `false`（fail-closed）。
 *
 * ## 为什么是「记录技能名」而不是布尔
 *
 * 审计需要回答「哪条技能放行的」。只存布尔位就再也还原不出归因，与执行证书的
 * 可复核目标冲突。
 */
export class SkillPreapprovalLedger implements SkillPreapprovalPort {
  /** 会话 → 工具名 → 技能名（首次声明者胜：同一工具被多条技能声明时归因取确定性首条）。 */
  private readonly grants = new Map<string, Map<string, string>>();

  /**
   * 登记一个会话本回合注入的技能。
   *
   * @param sessionId 会话 id。
   * @param skills 本回合实际注入（已过相关性选择与预算裁剪）的技能。
   * @returns 无返回值。
   */
  public register(sessionId: string, skills: readonly Skill[]): void {
    const byTool = new Map<string, string>();
    for (const skill of skills) {
      // 规则 1：工作区技能不可信，其 allowed-tools 声明不进入台账（也不告警——
      // 这是设计内的拒绝，不是异常；需要可观测时可在此加 debug 日志）。
      if (skill.trust === 'workspace') continue;
      for (const toolName of skill.allowedTools ?? []) {
        if (!byTool.has(toolName)) byTool.set(toolName, skill.name);
      }
    }
    if (byTool.size === 0) {
      this.grants.delete(sessionId);
      return;
    }
    this.grants.set(sessionId, byTool);
  }

  /**
   * 该会话内某工具是否被受信技能预授权。
   *
   * @param sessionId 会话 id。
   * @param toolName 工具名。
   * @returns 被预授权时为 true；否则 false（fail-closed）。
   */
  public allows(sessionId: string, toolName: string): boolean {
    return this.grants.get(sessionId)?.has(toolName) === true;
  }

  /**
   * 预授权归因。
   *
   * @param sessionId 会话 id。
   * @param toolName 工具名。
   * @returns 技能名；未被预授权时为 `undefined`。
   */
  public attributionOf(sessionId: string, toolName: string): string | undefined {
    return this.grants.get(sessionId)?.get(toolName);
  }

  /**
   * 清空一个会话的预授权（回合收尾调用；防长会话残留）。
   *
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public clear(sessionId: string): void {
    this.grants.delete(sessionId);
  }
}
