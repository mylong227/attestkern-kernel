import type { Skill } from '../../contracts/ports/skill/skill.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import { TOOL_TARGET_ARGUMENTS } from '../../contracts/ports/tool/toolTargetArguments.ts';
import type {
  SkillPreapprovalGrant,
  SkillPreapprovalPort,
} from '../../contracts/ports/security/skillPreapprovalPort.ts';
import { commandGlob } from '../adapters/approval/commandGlob.ts';

/**
 * 技能预授权台账（R7 / SEP-2640 `allowed-tools` 的单一实现）。
 *
 * ## 输入
 *
 * 每回合注入的技能（`SessionInjector` 已经按 prompt 完成相关性选择）——本类**不做选择**，
 * 只回答「该会话内这次调用是否被受信技能预授权」。
 *
 * ## 四条硬规则
 *
 * 1. **只认显式受信档**：`trust === 'bundled'` 才登记；`workspace`、**缺省**与任何未知值
 *    一律忽略。工作区 `SKILL.md` 是模型可写内容，允许它声明免审批等于用「写文件」换取
 *    「任意命令执行」；缺省/未知档不让猜（fail-closed，2026-12-11 收口）。
 * 2. **参数级条目只在命令类目标上匹配**：`<toolName>:<glob>` 用 `CommandGlob` 匹配该调用的
 *    命令目标文本（目标参数被声明为 `command` 的工具，见 `TOOL_TARGET_ARGUMENTS`）；
 *    其它工具该形态一律不授信（把路径/URL/代码当命令 glob 无法复核）。
 * 3. **预授权只替代人工审批**：角色 / 计划态 / 沙箱裁决在门禁链上照常执行（调用点顺序保证）。
 * 4. **按会话隔离 + 回合收尾清空**：同一 runtime 内并发会话不得互相预授权；未登记的会话恒
 *    `false`。`clear(sessionId)` 由回合收尾调用，一轮结束即失效（防长会话残留）。
 *
 * ## 为什么是「记录技能名 + 条目」而不是布尔
 *
 * 审计需要回答「哪条技能、凭哪一条放行的」。只存布尔位就再也还原不出归因，与执行证书的
 * 可复核目标冲突。
 */
export class SkillPreapprovalLedger implements SkillPreapprovalPort {
  /** 参数级条目的分隔符：`<toolName>:<glob>`（工具名不含 `:`，按首个 `:` 切分）。 */
  private static readonly ENTRY_SEPARATOR = ':';
  /** 会话 → 条目原文 → 技能名（首次声明者胜：同一条目被多条技能声明时归因取确定性首条）。 */
  private readonly grants = new Map<string, Map<string, string>>();

  /**
   * 登记一个会话本回合注入的技能。
   *
   * @param sessionId 会话 id。
   * @param skills 本回合实际注入（已过相关性选择与预算裁剪）的技能。
   * @returns 无返回值。
   */
  public register(sessionId: string, skills: readonly Skill[]): void {
    const byEntry = new Map<string, string>();
    for (const skill of skills) {
      // 规则 1：只有显式 bundled 才受信。workspace 与「缺省/未知」都不登记——工作区内容
      // 不可信，缺省档不猜（旧实现把「未标注」当受信，等于让漏标一条就是永久免审批）。
      if (skill.trust !== 'bundled') continue;
      for (const entry of skill.allowedTools ?? []) {
        if (entry === '' || byEntry.has(entry)) continue;
        byEntry.set(entry, skill.name);
      }
    }
    if (byEntry.size === 0) {
      this.grants.delete(sessionId);
      return;
    }
    this.grants.set(sessionId, byEntry);
  }

  /**
   * 该会话内某次工具调用是否被受信技能预授权。
   *
   * @param sessionId 会话 id。
   * @param call 工具调用。
   * @returns 被预授权时为 true；否则 false（fail-closed）。
   */
  public allows(sessionId: string, call: ToolCall): boolean {
    return this.attributionOf(sessionId, call) !== undefined;
  }

  /**
   * 预授权归因（技能名 + 命中的条目原文）。
   *
   * @param sessionId 会话 id。
   * @param call 工具调用（命令类工具的参数级条目据此匹配目标文本）。
   * @returns 命中归因；未被预授权时为 `undefined`。
   */
  public attributionOf(sessionId: string, call: ToolCall): SkillPreapprovalGrant | undefined {
    const byEntry = this.grants.get(sessionId);
    if (byEntry === undefined) {
      return undefined;
    }
    // 按声明顺序取首个命中：同一次调用可能被多条条目覆盖，归因必须确定性可复现。
    for (const [entry, skillName] of byEntry) {
      if (SkillPreapprovalLedger.matches(entry, call)) {
        return { skillName, entry };
      }
    }
    return undefined;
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

  /**
   * 条目是否覆盖本次调用。
   *
   * @param entry `allowed-tools` 条目原文（`<toolName>` 或 `<toolName>:<glob>`）。
   * @param call 工具调用。
   * @returns 覆盖时为 true；形状非法 / 非命令类目标 / 目标不匹配一律 false（fail-closed）。
   */
  private static matches(entry: string, call: ToolCall): boolean {
    const separator = entry.indexOf(SkillPreapprovalLedger.ENTRY_SEPARATOR);
    // 工具名粒度：精确相等（不做前缀/包含匹配，避免 `shell` 顺带放过 `shell_job`）。
    if (separator < 0) {
      return entry === call.name;
    }
    const toolName = entry.slice(0, separator);
    const pattern = entry.slice(separator + 1);
    if (toolName === '' || pattern === '' || toolName !== call.name) {
      return false;
    }
    const command = SkillPreapprovalLedger.commandOf(call);
    if (command === undefined) {
      // 规则 2：非命令类目标（路径/URL/代码/查询词…）不参与参数级 glob——无法复核即不授信。
      return false;
    }
    // 按原文匹配（不规范化）：参数级**放行**取 fail-closed 方向，大小写/空白变体不自动放宽。
    return commandGlob.matches(pattern, command);
  }

  /**
   * 取该调用的命令目标文本（仅「目标参数被声明为 `command`」的工具）。
   *
   * 判据来自 `TOOL_TARGET_ARGUMENTS`（目标参数的单一真源），不另立工具名单；
   * 表外工具 / 非 `command` 目标一律视作「非命令类」，参数级条目不生效。
   *
   * @param call 工具调用。
   * @returns 命令原文；非命令类工具或无有效命令时为 `undefined`。
   */
  private static commandOf(call: ToolCall): string | undefined {
    const declared = TOOL_TARGET_ARGUMENTS[call.name];
    if (declared === undefined || !declared.includes('command')) {
      return undefined;
    }
    const command = call.arguments['command'];
    return typeof command === 'string' && command !== '' ? command : undefined;
  }
}
