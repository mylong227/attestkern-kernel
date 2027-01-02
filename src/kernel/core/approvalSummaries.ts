import type { ApprovalSummary } from '../../contracts/ports/runtime/approval/approvalSummary.ts';
import type { ToolIntent } from '../../contracts/ports/security/toolIntent/toolIntent.ts';
import { ToolEffectClasses } from '../../contracts/ports/security/contextTaint/toolEffectClasses.ts';

/**
 * 统一审批摘要投影（SA-02）：把已分类的工具意图投宿主可读的独立轴视图。
 *
 * 输入是 {@link ToolIntent}（门禁在 `gate()` 已取得），不重复分类；
 * 效应类委托 contracts 层唯一映射（与审计 step-up 同口径）。纯计算，无状态。
 */
export class ApprovalSummaries {
  // 纯静态类：禁止实例化。
  private constructor() {}

  /**
   * 投影一次待裁决调用的审批摘要。
   * @param intent 已分类的工具意图（含脱敏目标由调用方拼接）。
   * @param target 脱敏目标摘要（与挂起项 `target` 同源）。
   * @returns 统一审批摘要。
   */
  public static of(intent: ToolIntent, target: string): ApprovalSummary {
    const effectClass = ToolEffectClasses.ofIntent(intent);
    const axes = {
      readOnly: effectClass === 'READ_ONLY' && intent.kind === 'read',
      touchesNetwork: intent.kind === 'network',
      writesFiles: intent.kind === 'write' || intent.kind === 'delete',
      mutatesState: effectClass !== 'READ_ONLY',
    };
    return Object.freeze({
      tool: intent.tool,
      target,
      intentKind: intent.kind,
      risk: intent.risk,
      effectClass,
      axes: Object.freeze(axes),
      statement: ApprovalSummaries.statementOf(intent, target),
    });
  }

  /** 一句话人读陈述（审批弹窗/CLI 直接展示）。 */
  private static statementOf(intent: ToolIntent, target: string): string {
    const scope = intent.reasons.length ? `（${String(intent.reasons.join('；'))}）` : '';
    const actions: Readonly<Record<ToolIntent['kind'], string>> = {
      read: '读取',
      write: '写入',
      delete: '删除/回滚',
      exec: '执行命令',
      network: '联网访问',
      memory: '读写记忆',
      state: '修改任务状态',
      external_tool: '调用外部工具',
      unknown: '操作',
    };
    const risk = intent.risk === 'high' ? '高风险动作' : intent.risk === 'medium' ? '需确认' : '常规动作';
    return `${String(actions[intent.kind])}「${target}」——${risk}${scope}`;
  }
}
