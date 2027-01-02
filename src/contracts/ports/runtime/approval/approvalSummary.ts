import type { ToolEffectClass } from '../../security/contextTaint/toolEffectClass.ts';
import type { ToolIntentKind } from '../../security/toolIntent/toolIntentKind.ts';
import type { ToolIntentRisk } from '../../security/toolIntent/toolIntentRisk.ts';

/**
 * 统一审批摘要（SA-02）。
 *
 * 把一次待裁决工具调用的副作用维度投影为宿主可直接展示的独立轴视图：
 * 写入、联网、状态影响各自成轴，不压成单一「只读/风险」枚举。摘要只含
 * 脱敏标识与分类结论——宿主只读展示，不接触可修改的内部执行上下文。
 */
export interface ApprovalSummary {
  /** 工具名。 */
  readonly tool: string;
  /** 脱敏目标摘要（与挂起项 `target` 同源）。 */
  readonly target: string;
  /** 意图类别（与 `ToolIntentClassifier` 同口径）。 */
  readonly intentKind: ToolIntentKind;
  /** 风险级。 */
  readonly risk: ToolIntentRisk;
  /** 效应类（step-up 审计口径，与 `ContextTaint.effectClassOf` 同源映射）。 */
  readonly effectClass: ToolEffectClass;
  /** 独立维度轴（每个轴单独判断，不合并）。 */
  readonly axes: {
    /** 只读：不落盘、不改状态、不联网、不执行。 */
    readonly readOnly: boolean;
    /** 联网：发起对外网络请求。 */
    readonly touchesNetwork: boolean;
    /** 落盘：写入或删除持久文件。 */
    readonly writesFiles: boolean;
    /** 改状态：影响会话外的持久状态（含执行与删除）。 */
    readonly mutatesState: boolean;
  };
  /** 一句话人读摘要（面向审批弹窗/CLI 的中文陈述）。 */
  readonly statement: string;
}
