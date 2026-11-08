import type {
  SandboxAction,
  SandboxDecision,
  SandboxDenialCategory,
} from '../../../contracts/ports/runtime/sandbox.ts';
import { dangerousCommands } from './dangerousCommands.ts';
import { WorkspaceGuard } from '../../util/workspaceGuard.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/**
 * 单条危险命令规则。
 *
 * - `string`：`dangerous-commands.json` 口径的**规范化子串短语**（大小写不敏感、空白已折叠）；
 * - `RegExp`：对**原始命令**执行的正则（适配器补充规则走这条）。
 */
export type CommandRule = string | RegExp;

/** 命令策略选项（`PolicySandbox` / `RestrictedSandbox` 的参数化差异全部在这里）。 */
export interface CommandPolicyOptions {
  /** 工作区根目录（路径白名单基准，越界即拒绝）。 */
  readonly workspaceRoot: string;
  /**
   * 拒绝原因前缀（形如 `命中危险命令规则: `）。
   *
   * 为什么是选项：两个适配器的既有文案不同（policy 与 restricted 的拒绝原因都被测试/日志
   * 当作对外语义），收敛实现时**不得**顺手改文案，故把前缀参数化而不是二选一。
   */
  readonly reasonPrefix: string;
  /** 额外**正则**模式（用户扩展；追加在适配器规则之后）。 */
  readonly extraPatterns?: readonly RegExp[] | undefined;
  /** 适配器级附加规则（字符串或正则；插在默认规则之后、用户 `extraPatterns` 之前）。 */
  readonly extraRules?: readonly CommandRule[] | undefined;
  /**
   * 网络工具分类器：命中任一规则时若返回 true，拒绝归 `network` 类别（否则 `command`）。
   * 缺省不做网络分类（policy 档的历史行为）。
   */
  readonly networkClassifier?: ((command: string) => boolean) | undefined;
  /** 命中危险规则时是否追加 {@link CommandPolicy.guidanceFor} 的可行动提示（缺省 false）。 */
  readonly guidance?: boolean | undefined;
}

/**
 * 命令策略：危险命令黑名单 + 工作区路径白名单的**唯一实现**。
 *
 * 2026-11-08 审计 P2（第二份手写 ⇒ 一个共享类）：`PolicySandbox` 与 `RestrictedSandbox` 曾各自
 * 持有 `patterns` 数组、同一套 `checkCommand` 循环、同一份 `checkPath`、同一段 `guidanceFor`，
 * 且已经漂移——只有 restricted 做网络分类、只有 policy 追加可行动提示。现在两者都退化为
 * 「默认规则 + 自己的附加规则 + 文案前缀 + 分类/提示开关」的组合，判定逻辑只此一份。
 *
 * 判定顺序（保持两档既有语义）：
 *  1. 规则表逐条匹配（字符串对规范化命令做子串包含，正则对原始命令做 `test`）；
 *  2. 规则表未命中时做**结构层**判定（`rm` 的递归 + 强制旗标集，见 `DangerousCommands.match`）；
 *  3. 未命中即放行（`{ allowed: true }`）。
 * 路径动作与命令无关：工作区内放行，越界拒绝并归 `path`。
 */
export class CommandPolicy {
  /** 规则表（默认短语 + 适配器附加规则 + 用户正则）。 */
  private readonly patterns: readonly CommandRule[];
  /** 工作区路径守卫（白名单判定委托给它）。 */
  private readonly guard: WorkspaceGuard;
  /** 拒绝原因前缀。 */
  private readonly reasonPrefix: string;
  /** 网络工具分类器（undefined = 不分类）。 */
  private readonly networkClassifier: ((command: string) => boolean) | undefined;
  /** 是否追加可行动提示。 */
  private readonly guidance: boolean;

  /**
   * @param options 命令策略选项（工作区、文案前缀、附加规则、分类器与提示开关）。
   */
  public constructor(options: CommandPolicyOptions) {
    this.guard = new WorkspaceGuard(options.workspaceRoot);
    this.patterns = [
      ...dangerousCommands.defaults(),
      ...(options.extraRules ?? []),
      ...(options.extraPatterns ?? []),
    ];
    this.reasonPrefix = options.reasonPrefix;
    this.networkClassifier = options.networkClassifier;
    this.guidance = options.guidance === true;
  }

  /**
   * 裁决动作（命令走黑名单，路径走白名单；命中即 fail-closed 拒绝）。
   * @param action 待裁决的沙箱动作。
   * @returns 决策结果。
   */
  public async check(action: SandboxAction): Promise<SandboxDecision> {
    return action.kind === 'command'
      ? this.checkCommand(action.target)
      : this.checkPath(action.target);
  }

  /**
   * 命令门禁：命中危险/网络规则即拒绝并归类。
   * @param command 待检查的命令串。
   * @returns 决策结果（命中时附规则来源与 `command` / `network` 类别）。
   */
  private checkCommand(command: string): SandboxDecision {
    const normalized = dangerousCommands.normalize(command);
    for (const pattern of this.patterns) {
      const hit =
        typeof pattern === 'string' ? normalized.includes(pattern) : pattern.test(command);
      if (hit) {
        return this.deny(typeof pattern === 'string' ? pattern : pattern.source, command);
      }
    }
    // 结构层：`rm` 的递归 + 强制旗标**集合**语义。短语表只能枚举字面顺序，`rm -f -r` 必然漏网；
    // 判定复用 `DangerousCommands.match`（单一真源），不在此另写一份旗标解析。
    const structural = dangerousCommands.match(command);
    return structural === null ? { allowed: true } : this.deny(structural, command);
  }

  /**
   * 组装拒绝决策（类别与提示在此统一，两个适配器不再各写一份）。
   * @param label 命中的规则文本（字符串短语或正则 source）。
   * @param command 原始命令串（网络分类器对原文判定）。
   * @returns 拒绝决策。
   */
  private deny(label: string, command: string): SandboxDecision {
    const category: SandboxDenialCategory =
      this.networkClassifier !== undefined && this.networkClassifier(command)
        ? 'network'
        : 'command';
    const hint = this.guidance ? CommandPolicy.guidanceFor(label) : '';
    return { allowed: false, reason: `${this.reasonPrefix}${label}${hint}`, category };
  }

  /**
   * 给危险命令规则补一句可行动提示（不改变拦截结果，只把「为什么/怎么改」说清）。
   * @param label 命中的规则文本。
   * @returns 以「；」开头的提示；无匹配时为空串。
   */
  private static guidanceFor(label: string): string {
    if (
      /node -e|node -eval|python3? -c|perl -e|ruby -e|php -r|powershell -c|pwsh -c|invoke-expression|-encodedcommand/u.test(
        label,
      )
    ) {
      return KernelTexts.get('commandPolicy.guidanceFor.result.1');
    }
    // 结构层命中的 label 是 `rm(recursive+force)`（不是字面 `rm -`），同一类「递归删除」提示
    // 也适用；这是 2026-11-08 审计 P2 新增结构层规则时补的分支，不改变既有文案。
    if (
      /rm -|rm\(recursive\+force\)|del \/|erase \/|rmdir \/|remove-item|find -delete|xargs rm/u.test(
        label,
      )
    ) {
      return KernelTexts.get('commandPolicy.guidanceFor.result.2');
    }
    return '';
  }

  /**
   * 路径门禁：工作区外即拒绝。
   * @param target 待检查的路径。
   * @returns 决策结果（越界时附 `path` 类别）。
   */
  private checkPath(target: string): SandboxDecision {
    if (this.guard.isInside(target)) {
      return { allowed: true };
    }
    return { allowed: false, reason: KernelTexts.get('commandPolicy.checkPath.reason.1', { arg0: String(target) }), category: 'path' };
  }
}
