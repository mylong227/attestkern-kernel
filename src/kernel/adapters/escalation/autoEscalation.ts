import type { EscalationDecision } from '../../../contracts/ports/runtime/escalation/escalationDecision.ts';
import type { EscalationPort } from '../../../contracts/ports/runtime/escalation/escalationPort.ts';
import type { EscalationRequest } from '../../../contracts/ports/runtime/escalation/escalationRequest.ts';
import { dangerousCommands } from '../sandbox/dangerousCommands.ts';
import type { AutoEscalationOptions } from "./autoEscalation/autoEscalationOptions.ts";
export type { AutoEscalationOptions } from "./autoEscalation/autoEscalationOptions.ts";

/** 自动升级适配器：非危险动作被沙箱拒绝即自动提权重试（省交互）；危险动作仍 abort 不绕过。 */
export class AutoEscalation implements EscalationPort {
  /**
   * 升级器标识：固定为 'auto'，用于区分被沙箱拒绝后自动提权重试的实现。
   */
  public readonly name = 'auto';

  /** 危险动作前缀表（缺省 rm/del/sudo/mkfs/dd；命中即 abort，不提权）。 */
  private readonly blockPrefixes: readonly string[];

  /**
   * 前缀表是否来自缺省（未显式覆盖）。
   *
   * 只有缺省档才叠加单一真源的**结构层**判定（`rm` 的递归+强制旗标集合）——
   * 显式传 `blockPrefixes` 是「我只要你给的这几条」的契约，不能再塞内置规则。
   */
  private readonly builtinTable: boolean;

  public constructor(
    /** 升级选项（可覆盖默认危险前缀表）。 */
    options: AutoEscalationOptions = {},
  ) {
    this.blockPrefixes = options.blockPrefixes ?? ['rm ', 'del ', 'sudo', 'mkfs', 'dd '];
    this.builtinTable = options.blockPrefixes === undefined;
  }

  /** 危险前缀命中即 abort；否则 escalate（提权重试）。
   * @param request 升级请求（target 为被沙箱拒绝的动作目标字符串）。
   * @returns 'abort'（危险动作）或 'escalate'（普通动作自动提权）。
   */
  public async decide(request: EscalationRequest): Promise<EscalationDecision> {
    // 2026-12-12 CR3：判定必须与命令策略同一套规范化（小写 + 折叠空白 + 去首尾空白）。
    // 旧实现直接 `target.startsWith(prefix)`：`RM -rf /`、`rm\t-rf /`、` rm -rf /`
    // 都不命中前缀表 ⇒ 返回 'escalate'，危险命令被送去提权重试（本类承诺的「仍 abort」失效）。
    const target = dangerousCommands.normalize(request.target);
    if (this.blockPrefixes.some((prefix) => AutoEscalation.hitsPrefix(target, dangerousCommands.normalize(prefix)))) {
      return 'abort';
    }
    // 结构层（`rm` 的递归 + 强制旗标**集合**）只在缺省表下叠加：显式 blockPrefixes 是契约覆盖。
    if (this.builtinTable && dangerousCommands.match(target) !== null) {
      return 'abort';
    }
    return 'escalate';
  }

  /**
   * 按词边界判定前缀命中（`rm` 命中 `rm -rf /`，不误伤 `rmdir`）。
   * @param target 已规范化的命令串。
   * @param prefix 已规范化的前缀。
   * @returns 命中为 true。
   */
  private static hitsPrefix(target: string, prefix: string): boolean {
    return prefix !== '' && (target === prefix || target.startsWith(`${prefix} `));
  }
}
