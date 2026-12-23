import messages from '../../../../defaults/harness-texts.json' with { type: 'json' };
import hints from '../../../../defaults/bootstrap-texts.json' with { type: 'json' };
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { ChecklistTextKey } from "./checklistTextKey.ts";
import type { CompactionTextKey } from "./compactionTextKey.ts";
import type { CompletionTextKey } from "./completionTextKey.ts";
import type { ContextTextKey } from "./contextTextKey.ts";
import type { EvolutionTextKey } from "./evolutionTextKey.ts";
import type { GoalTextKey } from "./goalTextKey.ts";
import type { GuardianTextKey } from "./guardianTextKey.ts";
import type { LongHorizonTextKey } from "./longHorizonTextKey.ts";
import type { LoopNudgeKey } from "./loopNudgeKey.ts";
import type { MemoryTextKey } from "./memoryTextKey.ts";
import type { PlanningTextKey } from "./planningTextKey.ts";
import type { ProbeTextKey } from "./probeTextKey.ts";
import type { ReviewTextKey } from "./reviewTextKey.ts";
import type { RuntimeTextKey } from "./runtimeTextKey.ts";
import type { SyntheticMessagesTextKey } from "./syntheticMessagesTextKey.ts";
import type { WorkflowTextKey } from "./workflowTextKey.ts";
import { TextTemplate } from '../../../foundation/textTemplate.ts';
import type { HarnessTextsData } from "./harnessTextsData.ts";
import { harnessTextsShape } from "./harnessTextsValues.ts";

if (!harnessTextsShape(messages)) {
  throw new AttestError(ErrorCode.INTERNAL_ERROR, TextTemplate.replace(hints['textCatalog.shapeMismatch'], {
    name: 'harness-texts', hint: hints['harnessTexts.shapeHint'],
  }));
}

/** 回合与工具共用的提示文案。 */
export class HarnessTexts {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /** 使用包内已校验的只读文案。 */
  public static load(): HarnessTextsData {
    return messages;
  }

  /** 编码 Agent 常驻提示。 */
  public static codingAgent(platform: string, shell: string): string {
    const data = HarnessTexts.load();
    return TextTemplate.render(data.prompts.codingAgent, {
      environmentSection: HarnessTexts.environment(platform, shell),
    });
  }

  /** 运行环境段（按平台方言）。 */
  public static environment(platform: string, shell: string): string {
    const data = HarnessTexts.load();
    const lines =
      platform === 'win32' ? data.prompts.environmentWin32 : data.prompts.environmentPosix;
    return TextTemplate.render(lines, { platform, shell });
  }

  /** 失控纠偏文案。 */
  public static loopNudge(kind: LoopNudgeKey): string {
    return HarnessTexts.load().loopNudges[kind];
  }

  /** 完成闸门文案（多行模板）。 */
  public static completion(key: CompletionTextKey, values: Record<string, string>): string {
    const value = HarnessTexts.load().completion[key];
    return Array.isArray(value)
      ? TextTemplate.render(value, values)
      : TextTemplate.replace(value, values);
  }

  /** 复杂任务规划要求。 */
  public static planningDirective(why: string): string {
    return TextTemplate.render(HarnessTexts.load().planning.directive, { why });
  }

  /** 复杂任务判定原因文案。 */
  public static planningReason(key: PlanningTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().planning[key], values);
  }

  /** 续跑引导。 */
  public static resumeGuidance(suffix: string): string {
    return TextTemplate.render(HarnessTexts.load().resume.guidance, { suffix });
  }

  /** 已成功写类调用清单后缀。 */
  public static completedSuffix(list: string): string {
    if (list === '') return '';
    return TextTemplate.replace(HarnessTexts.load().resume.completedSuffix, { list });
  }

  /** 收尾检查清单文案（多行模板）。 */
  public static checklist(key: ChecklistTextKey, values: Record<string, string>): string {
    const value = HarnessTexts.load().checklist[key];
    return Array.isArray(value)
      ? TextTemplate.render(value, values)
      : TextTemplate.replace(value, values);
  }

  /** Agent 失败留痕文案。 */
  public static turnFailure(message: string): string {
    return TextTemplate.replace(HarnessTexts.load().agent.turnFailure, { message });
  }

  /** Guardian 审查提示文案（多行模板逐行 join；单行模板直接替换）。 */
  public static guardian(key: GuardianTextKey, values: Record<string, string> = {}): string {
    const value = HarnessTexts.load().guardian[key];
    return Array.isArray(value)
      ? TextTemplate.render(value, values)
      : TextTemplate.replace(value, values);
  }

  /** 目标达成评审文案。 */
  public static goal(key: GoalTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().goal[key], values);
  }

  /** 长期记忆蒸馏文案。 */
  public static memory(key: MemoryTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().memory[key], values);
  }

  /** 独立 diff 审查文案。 */
  public static review(key: ReviewTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().review[key], values);
  }

  /** 上下文裁剪提示文案。 */
  public static context(key: ContextTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().context[key], values);
  }

  /** 运行期注入提示文案。 */
  public static runtime(key: RuntimeTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().runtime[key], values);
  }

  /** 工作流注入文案。 */
  public static workflow(key: WorkflowTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().workflow[key], values);
  }

  /** 压缩重建文案。 */
  public static compaction(key: CompactionTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().compaction[key], values);
  }

  /** 长时程 primer 文案。 */
  public static longHorizon(key: LongHorizonTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().longHorizon[key], values);
  }

  /** 合成 user 消息前缀。 */
  public static syntheticMessages(key: SyntheticMessagesTextKey): string {
    return HarnessTexts.load().syntheticMessages[key];
  }

  /** 能力探针文案。 */
  public static probe(key: ProbeTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().probe[key], values);
  }

  /** 进化（RLVR）文案。 */
  public static evolution(key: EvolutionTextKey, values: Record<string, string> = {}): string {
    return TextTemplate.replace(HarnessTexts.load().evolution[key], values);
  }
}
