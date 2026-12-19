import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { SkillRegistryPort } from "../../../contracts/ports/skill/skillRegistryPort.ts";
import type { SkillPreapprovalPort } from "../../../contracts/ports/security/skillPreapprovalPort.ts";
import type { RuntimeFlagsPort } from '../../../contracts/ports/runtime/runtimeFlagsPort.ts';

/** 会话注入依赖。
 *
 * 存在理由（2026-10-03）：这三项注入此前是 `core/agent.ts` 的 5 个私有方法，把 `Agent` 推过
 * 编码标准的上帝类阈值（>25 方法）。它们依赖面很窄（技能注册表 + 长期记忆端口 + 事件日志），
 * 且**只做「往 recorder 追加 system 事件」**这一件事，与主循环（回合/步执行/装配）无耦合，
 * 正是该被拆出去的一组职责。拆出后 `Agent` 回到 23 个方法，且注入逻辑可独立单测。
 */
export interface SessionInjectorDeps {
  /** 技能注册表（缺省 = 不注入技能）。 */
  readonly skills?: SkillRegistryPort | undefined;
  /** 长期记忆端口（缺省 = primer 无数据可注入）。 */
  readonly longTermMemory?: LongTermMemoryPort | undefined;
  /** 长期记忆强制作用域；缺省不限制。 */
  readonly memoryScopeId?: string | undefined;
  /** 只注入可信记忆（`trust:'untrusted'` 不进入 primer；缺省 false 保持旧行为）。 */
  readonly trustedOnly?: boolean | undefined;
  /** 多技能注入总字符预算（缺省 12000，也可用 `ATTESTKERN_SKILL_BUDGET_CHARS`）。 */
  readonly skillBudgetChars?: number | undefined;
  /**
   * 核心运维旋钮快照（阶段 1 / M1，可选）：由 `Agent` 从组合根注入，供 `memoryPrimerEnabled`
   * 等读取；缺省时回退到当前 env，保持直接构造 deps 的测试夹具零破坏。
   */
  readonly flags?: RuntimeFlagsPort | undefined;
  /**
   * 技能预授权台账（R7，可选）：本回合注入的受信技能经此登记 `allowed-tools`，
   * 门禁据此免人工审批。缺省 undefined ⇒ 零行为变更。
   */
  readonly skillPreapproval?: SkillPreapprovalPort | undefined;
}

