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
 * 这是典型的权限洗白。故本端口只接受**显式受信档**（`trust === 'bundled'`；缺省 / 未知档
 * 一律不授信）的声明，且预授权**只替代人工审批这一道**：角色门禁、计划门禁、沙箱裁决照常执行。
 *
 * ## 条目粒度（2026-12-11 收口）
 *
 * `allowedTools` 的每个条目有两种形态：
 *  - `"<toolName>"`：工具名粒度（沿用），该工具的任何调用都免人工审批；
 *  - `"<toolName>:<glob>"`：**参数级**，用 `CommandGlob`（`*`/`?`，整串锚定）匹配该调用的
 *    **命令目标文本**。仅对「目标参数被声明为 `command`」的命令类工具（shell 族，见
 *    `TOOL_TARGET_ARGUMENTS`）有意义；其它工具使用该形态**一律不授信**（fail-closed）——
 *    把路径/URL/代码当命令去 glob，等于用一个无法复核的模式换来宽泛免审批。
 *
 * 每次预授权放行都必须产生一条门禁审计事件（`reason` 带技能名**与命中的条目**），否则
 * 「谁凭哪一条放行的」在事后不可归因。
 */
import type { SkillPreapprovalGrant } from './skillPreapprovalPort/skillPreapprovalGrant.ts';
import type { Skill } from '../skill/skill.ts';
import type { ToolCall } from '../tool/tool/toolCall.ts';

export type { SkillPreapprovalGrant } from "./skillPreapprovalPort/skillPreapprovalGrant.ts";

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
   * 该会话内某次工具调用是否被**受信技能**预授权。
   *
   * 入参是完整调用（而非仅工具名）：参数级条目（`tool:glob`）必须看到本次的目标文本才能裁决。
   *
   * @param sessionId 会话 id（预授权按会话生效，不跨会话继承）。
   * @param call 工具调用（名称 + 入参；命令类工具据此匹配 glob）。
   * @returns 被预授权时为 true；未声明/不可信档/未知会话/目标不匹配一律 false（fail-closed）。
   */
  allows(sessionId: string, call: ToolCall): boolean;

  /**
   * 预授权的归因（哪条技能的哪个条目放行的），供审计事件携带。
   *
   * @param sessionId 会话 id。
   * @param call 工具调用（名称 + 入参）。
   * @returns 命中归因；未被预授权时为 `undefined`（fail-closed）。
   */
  attributionOf(sessionId: string, call: ToolCall): SkillPreapprovalGrant | undefined;

  /**
   * 清空一个会话的预授权（**回合收尾**调用：一轮结束即失效，防长会话残留）。
   *
   * 生命周期口径：`SessionInjector` 每回合按 prompt 重新登记；回合结束由
   * `AgentTurnFinalizer.finalize` 清空。缺了这一步，某回合注入过的技能会在**整个会话**里
   * 持续免审批——任务早已转向，旧授权却还挂着。
   *
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  clear(sessionId: string): void;
}
