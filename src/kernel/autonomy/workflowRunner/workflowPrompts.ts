import type { WorkflowStep } from '../../../contracts/ports/autonomy/workflowStep.ts';
import { PromptInjectionGuard } from '../../util/api/inputSafety.ts';
import { HarnessTexts } from '../../core/api/messages.ts';

/** 工作流步骤提示词构造与上游产出消毒。 */
export class WorkflowPrompts {
  /**
   * 构造带前序产出的提示词。
   * @param step 当前步骤
   * @param blackboard 前序产出（仅取 dependsOn 引用的条目）
   * @returns 注入依赖产出后的提示词
   */
  public static promptFor(step: WorkflowStep, blackboard: Record<string, string>): string {
    const deps = step.dependsOn ?? [];
    if (deps.length === 0) {
      return step.prompt;
    }
    // 2026-11-07 审计 P1-56：前序产出是不可信文本（子回合可能读了网页/外部内容），
    // 直接拼进下游 prompt 等于把间接提示注入传下去。逐条过确定性注入扫描，命中即隔离。
    const context = deps
      .map((dep) =>
        HarnessTexts.workflow('dependencyBlock', {
          dep,
          text: WorkflowPrompts.sanitizeUpstream(
            blackboard[dep] ?? HarnessTexts.workflow('noUpstreamOutput'),
          ),
        }),
      )
      .join('\n\n');
    return `${step.prompt}\n\n${HarnessTexts.workflow('stepContextHeader')}\n${context}`;
  }


  /**
   * 下游 prompt 的前序产出消毒：疑似指令注入整段隔离，正常文本原样返回。
   * @param text 前序步骤产出。
   * @returns 可安全拼接的文本。
   */
  private static sanitizeUpstream(text: string): string {
    const scan = PromptInjectionGuard.scanForInjection(text, 'unknown');
    return scan.blocked
      ? HarnessTexts.workflow('upstreamIsolated')
      : text;
  }

}
