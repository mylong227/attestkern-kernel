/**
 * 技能预授权端口（R7 / SEP-2640 `allowed-tools` 的门禁侧投影）。
 *
 * ## 它解决什么
 *
 * Agent Skills 规范允许 `SKILL.md` 声明 `allowed-tools`（「这个技能会用到的工具」）。
 * 此前本仓只把它**解析出来**（`SkillMdCodec`）并**经 MCP 下发**（`mcpSkillService`），
 * 门禁链**零消费**——于是「预授权」只是个字段名，声明了也不会少一次人工弹框。
 *
 * ## 为什么不能直接放行
 *
 * 工作区里的 `SKILL.md` 是**不可信内容**（模型可写、可被投毒）。若工作区技能能声明
 * `allowed-tools: [shell]` 就静默免审批，等于用「写一个文件」换取「任意命令执行」——
 * 这是典型的权限洗白。故本端口只接受**受信档**（`trust` 为 `bundled` 或未标注的旧技能）
 * 的声明，且预授权**只替代人工审批这一道**：角色门禁、计划门禁、沙箱裁决照常执行。
 *
 * 每次预授权放行都必须产生一条门禁审计事件（`reason` 带技能名），否则「谁放行的」
 * 在事后不可归因。
 */
import type { Skill } from '../skill/skill.ts';

export interface SkillPreapprovalPort {
  /**
   * 登记一个会话本回合**实际注入**的技能（未注入的声明不生效）。
   *
   * @param sessionId 会话 id。
   * @param skills 本回合实际注入（已过相关性选择与预算裁剪）的技能。
   * @returns 无返回值。
   */
  register(sessionId: string, skills: readonly Skill[]): void;

  /**
   * 该会话内某工具是否被**受信技能**预授权。
   *
   * @param sessionId 会话 id（预授权按会话生效，不跨会话继承）。
   * @param toolName 工具名（注册用的工具标识）。
   * @returns 被预授权时为 true；未声明/不可信档/未知会话一律 false（fail-closed）。
   */
  allows(sessionId: string, toolName: string): boolean;

  /**
   * 预授权的归因（哪条技能放行的），供审计事件携带。
   *
   * @param sessionId 会话 id。
   * @param toolName 工具名。
   * @returns 技能名；未被预授权时为 `undefined`。
   */
  attributionOf(sessionId: string, toolName: string): string | undefined;
}
