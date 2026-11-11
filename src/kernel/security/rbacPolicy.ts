/**
 * RBAC-lite 策略引擎（商业化路线图 **F3** 的实现）。
 *
 * ## 设计取向：**用仓库自己的分类，而不是另立一张工具表**
 *
 * "哪些工具是写类"仓库早有唯一出处：`MUTATING_TOOL_NAMES`（会落盘/改事件流/持久化记忆/能跑任意命令）。
 * 所以角色不是靠"我列一遍工具名"，而是靠**规则**：
 *
 * | 角色 | 允许 | 额外拒绝 |
 * | --- | --- | --- |
 * | `viewer` | 工具清单中**非写类**的全部（自动覆盖将来新增的只读工具） | 治理类（见下） |
 * | `editor` | 除治理类之外的全部（写类仍要过**审批**那道门） | 治理类 |
 * | `admin` | 显式 `*` | 无 |
 *
 * **不写死工具清单**的代价是"新只读工具自动可用"，收益也在同一处——这正是本仓对
 * 「扩展接缝改一处漏一处」的一贯处理（见 `toolNames.ts` 的文件头）。
 *
 * ## 三条 fail-closed（都有判据）
 *
 * 1. **未知角色 ⇒ 全拒**（不是退回默认角色：配置写错字不得变成静默提权）；
 * 2. **未登记工具 ⇒ 全拒**（判断不了它是不是写类时，默认不许；`admin` 的 `*` 是**显式**声明，不算默认放行）；
 * 3. **拒绝即带原因**：点名角色、工具与缺什么（`viewer` 调 `write_file` ⇒ 明说"该角色无写权限"）。
 *
 * ## 治理类工具（跨角色 admin-only）
 *
 * `rollback`（还原工作区 + 截断事件流）与 `checkpoint`（落盘含文件内容的快照）改的是**治理状态本身**，
 * 属"所有者行为"：`viewer`/`editor` 一律拒，`admin` 放行。这条清单**显式**给出并附理由，
 * 不放任"顺手把新工具加进 admin-only"——加一个就要在判据里同步一条。
 *
 * @maturity L1 — 三角色矩阵 / 未知角色与未登记工具 fail-closed / 拒绝优先 / 原因可读 判据钉死
 * @maturityEvidence tests/unit/rbacPolicy.test.ts
 */
import { log } from '../util/logger.ts';
import { MUTATING_TOOL_NAMES, TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool.ts';
import type {
  RoleDecision,
  RoleDenialCode,
  RoleName,
  RolePolicyPort,
} from '../../contracts/ports/security/rolePolicy.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 角色规格（可被配置覆盖/扩展）。 */
export interface RoleSpec {
  /** 允许的工具模式（支持尾部 `*` 通配；`['*']` = 全部）。 */
  readonly allow: readonly string[];
  /** 拒绝的工具模式（**优先级高于** `allow`）。 */
  readonly deny?: readonly string[] | undefined;
  /** 是否允许写类工具（false ⇒ 写类一律拒，即使 `allow` 命中）。 */
  readonly mutating?: boolean | undefined;
}

/** 策略装配项。 */
export interface RbacPolicyOptions {
  /**
   * 工具清单（用于判定"是否已登记"与"哪些是写类"）。
   *
   * 可以给静态数组，也可以给**提供器**（每次裁决时求值）。为什么需要提供器
   * （2026-11-11 审计 P2）：MCP / 插件 / 宿主动态注册的工具在 `Runtime.createRuntime`
   * **之后**才进注册表，构造期快照会把它们永久判成「未登记」（连 admin 的 `*` 也救不回）。
   * 缺省取 `TOOL_NAMES` 的全部登记项（静态，不依赖运行时状态）。
   */
  readonly toolCatalog?: readonly string[] | (() => readonly string[]) | undefined;
  /** 角色表覆盖（缺省内建三角色；给出即**整体替换**，避免"半覆盖"产生难以推理的混合语义）。 */
  readonly roles?: Readonly<Record<RoleName, RoleSpec>> | undefined;
}

/** 跨角色 admin-only 的**治理类**工具（改的是治理状态本身；每条都附理由）。 */
const GOVERNANCE_TOOLS: readonly string[] = [
  // 还原工作区文件 + 截断事件流：属"所有者行为"，普通角色不得执行。
  TOOL_NAMES.rollback,
  // 落盘检查点快照（含工作区文件内容）：同上。
  TOOL_NAMES.checkpoint,
];

/** 内建角色表（可在装配时整体替换）。 */
const DEFAULT_ROLES: Readonly<Record<RoleName, RoleSpec>> = {
  viewer: { allow: ['*'], deny: GOVERNANCE_TOOLS, mutating: false },
  editor: { allow: ['*'], deny: GOVERNANCE_TOOLS, mutating: true },
  admin: { allow: ['*'] },
};

/** RBAC-lite 策略引擎。 */
export class RbacPolicy implements RolePolicyPort {
  /**
   * 写类工具集合（取自 `MUTATING_TOOL_NAMES`；**不另立一张表**——那是仓库对"写类"的唯一出处）。
   *
   * 存成 `ReadonlySet<string>` 而不是直接用原集合：原集合的元素类型是 `ToolName` 字面量联合，
   * 而工具调用传来的是 `string`（工具名可能来自远端/插件）。转一次比到处 `as` 干净。
   */
  private readonly mutating: ReadonlySet<string>;
  /** 角色表。 */
  private readonly roles: Readonly<Record<RoleName, RoleSpec>>;
  /** 工具清单取值器（静态数组或运行时提供器）。 */
  private readonly catalogSource: () => readonly string[];
  /** 上一次求值得到的清单集合（提供器返回同一数组时为快路径）。 */
  private catalogCache: { readonly names: readonly string[]; readonly set: ReadonlySet<string> } | undefined;

  /**
   * @param opts 工具清单与角色表覆盖（缺省取内建三角色）
   */
  public constructor(opts: RbacPolicyOptions = {}) {
    const source = opts.toolCatalog;
    this.catalogSource =
      typeof source === 'function'
        ? source
        : () => source ?? Object.values(TOOL_NAMES);
    this.mutating = new Set<string>(MUTATING_TOOL_NAMES);
    this.roles = opts.roles ?? DEFAULT_ROLES;
  }

  /**
   * 当前已登记工具集合（提供器形态每次裁决重新求值；数组未变时复用缓存集合）。
   * @returns 只读工具名集合。
   */
  private catalog(): ReadonlySet<string> {
    const names = this.catalogSource();
    if (this.catalogCache !== undefined && this.catalogCache.names === names) {
      return this.catalogCache.set;
    }
    const set: ReadonlySet<string> = new Set(names);
    this.catalogCache = { names, set };
    return set;
  }

  /**
   * 裁决某角色能否调用某工具（fail-closed）。
   * @param role 角色名
   * @param call 待裁决的工具调用
   * @returns 放行或带原因的拒绝
   */
  public decide(role: RoleName, call: ToolCall): RoleDecision {
    const spec = this.roles[role];
    if (spec === undefined) {
      return this.refuse(
        'unknown-role',
        role,
        call.name,
        KernelTexts.get('rbacPolicy.decide.result.1', { arg0: String(role), arg1: String(Object.keys(this.roles).join(' / ')) }),
      );
    }
    if (!this.catalog().has(call.name)) {
      return this.refuse(
        'tool-not-registered',
        role,
        call.name,
        KernelTexts.get('rbacPolicy.decide.result.2', { arg0: String(call.name), arg1: String(role) }),
      );
    }
    // 拒绝优先：治理类与显式 deny 先判，避免"allow: ['*'] 顺手放行"。
    if (RbacPolicy.matchesAny(spec.deny ?? [], call.name)) {
      return this.refuse(
        'governance-tool',
        role,
        call.name,
        KernelTexts.get('rbacPolicy.decide.result.3', { arg0: String(role), arg1: String(call.name) }),
      );
    }
    if (spec.mutating === false && this.mutating.has(call.name)) {
      return this.refuse(
        'mutating-denied',
        role,
        call.name,
        KernelTexts.get('rbacPolicy.decide.result.4', { arg0: String(role), arg1: String(call.name) }),
      );
    }
    if (!RbacPolicy.matchesAny(spec.allow, call.name)) {
      return this.refuse(
        'not-in-allowlist',
        role,
        call.name,
        KernelTexts.get('rbacPolicy.decide.result.5', { arg0: String(role), arg1: String(call.name), arg2: String(spec.allow.join(', ')) }),
      );
    }
    return { allow: true };
  }

  /**
   * 造一条拒绝结论，并**在这一处**落结构化日志（§12.1-4：每条拒绝路径都要可查）。
   *
   * 为什么集中在一处：拒绝分支散落时，"这条忘了记日志"是必然发生的——而审计最需要的恰恰是被拒的那几条。
   * @param code 可机读拒因码
   * @param role 角色名
   * @param tool 工具名
   * @param reason 可读原因（不含前缀；前缀由本方法统一加）
   * @returns 拒绝结论
   */
  private refuse(code: RoleDenialCode, role: RoleName, tool: string, reason: string): RoleDecision {
    log.warn('rbac.denied', { code, role, tool });
    return { allow: false, code, reason: KernelTexts.get('rbacPolicy.refuse.reason.1', { arg0: String(reason) }) };
  }

  /**
   * 角色能力摘要（供 CLI / 治理台展示）。
   * @param role 角色名
   * @returns 允许与拒绝的模式列表；未知角色为空
   */
  public describe(role: RoleName): {
    readonly allow: readonly string[];
    readonly deny: readonly string[];
  } {
    const spec = this.roles[role];
    if (spec === undefined) return { allow: [], deny: [] };
    const deny = [...(spec.deny ?? [])];
    if (spec.mutating === false) deny.push(...[...this.mutating].sort());
    return { allow: [...spec.allow], deny: [...new Set(deny)].sort() };
  }

  /**
   * 模式匹配（精确名或尾部 `*` 通配）。
   *
   * **只支持尾部通配**是有意的：`*foo` / `a*b` 这类中缀通配极难推理（安全策略里更容易被绕过），
   * 而"前缀 + 通配"覆盖了真实需求（如 `mcp__*`）。
   * @param patterns 模式列表
   * @param name 工具名
   * @returns 是否命中任一模式
   */
  private static matchesAny(patterns: readonly string[], name: string): boolean {
    for (const pattern of patterns) {
      if (pattern === '*') return true;
      if (pattern.endsWith('*')) {
        if (name.startsWith(pattern.slice(0, -1))) return true;
        continue;
      }
      if (pattern === name) return true;
    }
    return false;
  }
}
