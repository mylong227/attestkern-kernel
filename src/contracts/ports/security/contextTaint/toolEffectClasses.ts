import type { ToolIntent } from '../toolIntent/toolIntent.ts';
import type { ToolEffectClass } from './toolEffectClass.ts';

/**
 * 意图 → 效应类的唯一映射（SA-02）。
 *
 * `ContextTaint.effectClassOf` 与统一审批摘要共用同一口径：映射规则只在这一份，
 * 「审批摘要说只读、审计链说改状态」的漂移在对账时不可出现。纯计算，无状态。
 */
export class ToolEffectClasses {
  // 纯静态类：禁止实例化。
  private constructor() {}

  /**
   * 从意图分类映射效应类（与原 `ContextTaint.effectClassOf` 同规则）。
   * @param intent 已分类的工具意图。
   * @returns 效应类；未知意图按 `STATE_MUTATING`（保守）。
   */
  public static ofIntent(intent: ToolIntent): ToolEffectClass {
    if (intent.kind === 'read') return 'READ_ONLY';
    if (
      intent.kind === 'exec' ||
      intent.kind === 'network' ||
      intent.kind === 'delete' ||
      intent.risk === 'high'
    ) {
      return 'PRIVILEGED_ACTUATE';
    }
    return 'STATE_MUTATING';
  }
}
