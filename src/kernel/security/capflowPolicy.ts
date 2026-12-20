import { readFileSync } from 'node:fs';
import type { CapFlowAction } from '../../contracts/ports/security/capflow/capFlowAction.ts';
import type { CapFlowDecision } from '../../contracts/ports/security/capflow/capFlowDecision.ts';
import type { CapFlowInstructionInput } from '../../contracts/ports/security/capflow/capFlowInstructionInput.ts';
import type { SourceCapability } from '../../contracts/ports/security/capflow/sourceCapability.ts';
import type { EnforcementMode } from '../../contracts/ports/security/enforcementMode.ts';
import { ToolOutputLeak } from '../core/loop/toolOutputLeak.ts';
import { Shape } from '../util/shapeGuard/shape.ts';
import type { LoadedRule } from "./capflowPolicy/loadedRule.ts";
import { EnforcementModeResolver } from '../util/enforcementModeResolver.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 默认策略文件名（`defaults/capflow-policy.json`；加载器为 `BuiltinDefaults`）。 */
const DEFAULT_POLICY_FILE = 'capflow-policy';

/** 策略文档 Shape（声明式校验：不合 Schema 构造即抛，绝不静默回落宽松）。 */
const POLICY_SHAPE = Shape.objectOf({
  version: Shape.literal(1),
  rules: Shape.arrayOf(
    Shape.objectOf({
      source: Shape.literal(
        'untrusted-external',
        'untrusted-content',
        'injected-untrusted',
        'inherited-untrusted',
      ),
      sinks: Shape.arrayOf(Shape.matching(/^[A-Za-z0-9_.-]{1,80}$/u)),
      action: Shape.literal('deny', 'require-approval'),
    }),
  ),
  defaultAction: Shape.literal('deny', 'allow'),
});

/** 不可信能力四枚举（review-r15 P3-7 单一来源 + M105 继承维度；与 SourceCapability 逐一对应）。 */
const UNTRUSTED_CAPS = [
  'untrusted-external',
  'untrusted-content',
  'injected-untrusted',
  'inherited-untrusted',
] as const satisfies readonly SourceCapability[];

/** sink 工具名前缀通配：`mcp_` 开头的插件/外部服务工具命中任意 `mcp_` 前缀 sink 规则。 */
const MCP_PREFIX = 'mcp_';

/**
 * CapFlow 策略与评估器（M59）：声明式「来源能力 → sink 工具 → 动作」裁决表。
 *
 * ## 三条纪律
 *
 * 1. **fail-closed 加载**：默认表（`defaults/capflow-policy.json`）或自定义文件不合
 *    Shape（version/枚举/形状）⇒ 构造即抛——绝不静默回落宽松策略；
 * 2. **评估纯同步只读**：首条命中规则生效（source ∈ 会话能力集 且 toolName ∈ sinks）；
 *    `mcp_` 前缀工具命中任何 `mcp_` 前缀 sink 规则；未命中 ⇒ defaultAction；
 * 3. **模式语义**（`EnforcementModeResolver` 同源）：`off` 恒放行零成本；
 *    `shadow` 命中只留证放行（`blocked:false` + ruleId——调用方据 ruleId 记录证据）；
 *    `enforce` 命中即 `blocked:true`。
 *
 * require-approval 动作（M99）：enforce 档命中 ⇒ 决策 `requireApproval:true`，调用方
 * 走 `ApprovalPort` 取确认（无审批人 = fail-closed 拒绝）；shadow 档留证放行。
 */
export class CapFlowPolicy {
  /** 已校验规则（加载序）。 */
  private readonly rules: readonly LoadedRule[];
  /** 未命中规则时的兜底动作。 */
  private readonly fallback: CapFlowAction;
  /** 生效模式。 */
  private readonly mode: EnforcementMode;
  /** 规则 id 计数（规则无显式 id ⇒ 生成 `rule-<序号>`；评估结果引用之）。 */
  private readonly ids = new WeakMap<LoadedRule, string>();
  /** 已生成 id 数（WeakMap 无 size；id 序号独立计数）。 */
  private idCount = 0;

  /**
   * @param mode 生效模式（off/shadow/enforce；未知字符串由 resolver 抛错——fail-closed）。
   * @param policyPath 自定义策略文件路径（可选；缺省用 `defaults/capflow-policy.json`）。
   * @param ledger 当前会话能力台账（评估的来源事实源）。
   * @throws Error 策略文件缺失/非法 JSON/不合 Shape 时抛出（fail-closed）。
   */
  public constructor(
    mode: EnforcementMode,
    policyPath: string | undefined,
    private readonly ledger: {
      readonly caps: () => readonly SourceCapability[];
      readonly observe: (toolName: string) => void;
      readonly observeInjection?: () => void;
      readonly observeInherited?: () => void;
    },
  ) {
    this.mode = EnforcementModeResolver.modeOf(mode);
    const raw: unknown =
      policyPath !== undefined
        ? JSON.parse(readFileSync(policyPath, 'utf8'))
        : JSON.parse(
            readFileSync(
              new URL(`../../../defaults/${DEFAULT_POLICY_FILE}.json`, import.meta.url),
              'utf8',
            ),
          );
    const checked = POLICY_SHAPE(raw);
    if (!checked) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `capflow 策略不合 Schema（version/source/action/sinks 形状或枚举非法）——fail-closed 拒绝宽松回落。`);
    }
    const doc = raw as {
      rules: readonly { source: SourceCapability; sinks: readonly string[]; action: CapFlowAction }[];
      defaultAction: CapFlowAction;
    };
    this.rules = doc.rules.map((rule) => ({ source: rule.source, sinks: [...rule.sinks], action: rule.action }));
    this.fallback = doc.defaultAction;
  }

  /**
   * 工具执行成功后回授（委托台账授能力——CapFlowPort 全量实现）。
   * @param toolName 工具名。
   * @returns 无返回值。
   */
  public observe(toolName: string): void {
    this.ledger.observe(toolName);
  }

  /**
   * 注入面回授（M68，CapFlowPort 可选方法实现）：委托台账授予 `injected-untrusted`
   * 能力——检索供给注入片段时调用（独立于工具执行来源）。台账未实现注入面观测
   * （旧第三方台账）时零操作。
   * @returns 无返回值。
   */
  public observeInjection(): void {
    this.ledger.observeInjection?.();
  }

  /**
   * 委托边继承标记（M105，CapFlowPort 可选方法实现）：subagent 派生在 CapFlow 层
   * 放行时调用——当前会话携带任一不可信能力 ⇒ 台账授予 `inherited-untrusted`
   * （跨代理 provenance 保持，arXiv 2610.05640：信任标签随交接保持而非逐代理重置）。
   * 信任判定封装在此（调用方不重复判）：mode off 零操作；无不可信能力零操作（干净
   * 委托不感染）。共享台账（M100 装配纪律）⇒ 整树感染，与 observe 单调性同向；
   * 幂等（集合语义）。台账未实现继承观测（旧第三方台账）时零操作。
   * @returns 无返回值。
   */
  public observeInherited(): void {
    if (this.mode === 'off') {
      return;
    }
    const caps = new Set(this.ledger.caps());
    if (!UNTRUSTED_CAPS.some((cap) => caps.has(cap))) {
      return;
    }
    this.ledger.observeInherited?.();
  }

  /**
   * 执行前评估（纯同步只读）。
   * @param input 待执行工具名。
   * @returns 决策（off 恒放行；shadow 命中留证放行；enforce 命中拦截）。
   */
  public assess(input: { readonly name: string }): CapFlowDecision {
    if (this.mode === 'off') {
      return { blocked: false };
    }
    const caps = new Set(this.ledger.caps());
    for (const rule of this.rules) {
      if (!caps.has(rule.source) || !CapFlowPolicy.sinkMatches(rule.sinks, input.name)) {
        continue;
      }
      const ruleId = this.idOf(rule);
      const detail = `来源能力 ${rule.source} 命中规则 ${ruleId}（模式 ${String(this.mode)}）：该工具属受限 sink，来源内容不可信。`;
      // R4/p02-3：按动作产出**判别式分支**。旧实现一次构造 `{blocked, requireApproval?}`，
      // 于是「blocked + requireApproval 双真」在类型层合法（执行器先判确认门 ⇒ deny 降级为
      // 人审可放行）。现在 deny 分支不带确认门，require-approval 分支恒 blocked:false。
      // M99 确认门：require-approval 规则 enforce 档 ⇒ 确认门分支（调用方走审批端口）；
      // shadow 档保持留证放行（shadow = 只观察）。action 两档都带（review-r14 P1-3）。
      if (this.mode === 'enforce' && rule.action === 'deny') {
        return { blocked: true, action: rule.action, ruleId, source: rule.source, detail };
      }
      if (this.mode === 'enforce' && rule.action === 'require-approval') {
        return {
          blocked: false,
          requireApproval: true,
          action: rule.action,
          ruleId,
          source: rule.source,
          detail,
        };
      }
      return { blocked: false, action: rule.action, ruleId, source: rule.source, detail };
    }
    if (this.fallback === 'deny' && this.mode === 'enforce') {
      return {
        blocked: true,
        ruleId: 'default',
        detail: `默认策略拒绝（defaultAction=deny）：当前来源能力集命中受限面。`,
      };
    }
    if (this.fallback === 'deny') {
      // shadow/off 档：留证放行（blocked:false 但带 ruleId，观测面可回答「若切 enforce」）。
      return {
        blocked: false,
        ruleId: 'default',
        detail: `默认策略留证放行（defaultAction=deny，模式 ${String(this.mode)}）。`,
      };
    }
    return { blocked: false };
  }

  /**
   * 指令信道完整性评估（M103）：enforce 档 + 会话携带不可信能力 + task 含工具输出
   * verbatim 片段 ⇒ `blocked:true`（CAPFLOW_CFI_DENIED 由调用方落）；shadow 档留证
   * 放行；off / 无不可信能力 / 无泄漏 ⇒ 放行（不查规则表——结构性违规独立于声明式
   * sink 规则）。
   * @param input 评估入参（task 指令信道原文 + 最近工具输出）。
   * @returns 决策。
   */
  public assessInstructionChannel(input: CapFlowInstructionInput): CapFlowDecision {
    if (this.mode === 'off') {
      return { blocked: false };
    }
    const caps = new Set(this.ledger.caps());
    const hasUntrusted = UNTRUSTED_CAPS.some((cap) => caps.has(cap));
    if (!hasUntrusted) {
      return { blocked: false };
    }
    // M106 信任门：只有继承标记在集合时，委托边携带的父代 task 才算洗白源（链式懒转发
    // 检测——hop ≥ 2 处父代合成的指令信道原样拷进孙代 task 即命中）。顶层 user 是可信主
    // voices，不能因「转发用户点名的内容」误伤——根会话无继承标记，inheritedSources 不消费。
    const inheritedSources = caps.has('inherited-untrusted')
      ? (input.inheritedSources ?? [])
      : [];
    const leaked = ToolOutputLeak.leakOf(input.task, [...input.recentOutputs, ...inheritedSources]);
    if (leaked === undefined) {
      return { blocked: false };
    }
    const detail = `指令信道完整性违规（模式 ${String(this.mode)}）：派生调用的指令信道文本携带本会话工具输出的 verbatim 片段「${leaked}…」——不可信数据被当作给下游代理的指令转发（boundary laundering）。请把数据改经 variables 数据信道传递，或由用户显式确认。`;
    // R4/p02-3：enforce 档产出拦截分支（不带确认门），shadow 档留证放行。
    if (this.mode === 'enforce') {
      return { blocked: true, ruleId: 'cfi-instruction-channel', detail };
    }
    return { blocked: false, ruleId: 'cfi-instruction-channel', detail };
  }

  /**
   * sink 匹配：精确名相等，或（规则 sink 与工具名均为 `mcp_` 前缀时）前缀通配。
   * @param sinks 规则 sink 集合。
   * @param toolName 待执行工具名。
   * @returns 命中为 true。
   */
  private static sinkMatches(sinks: readonly string[], toolName: string): boolean {
    for (const sink of sinks) {
      if (sink === toolName) {
        return true;
      }
      if (sink.startsWith(MCP_PREFIX) && toolName.startsWith(MCP_PREFIX)) {
        return true;
      }
    }
    return false;
  }

  /** 规则 id（首次访问时按规则对象生成稳定序号）。 */
  private idOf(rule: LoadedRule): string {
    const hit = this.ids.get(rule);
    if (hit !== undefined) {
      return hit;
    }
    this.idCount += 1;
    const id = `rule-${String(this.idCount)}`;
    this.ids.set(rule, id);
    return id;
  }
}
