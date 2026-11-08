import { builtinDefaults } from './builtinDefaults.ts';
import { Shape } from './shapeGuard.ts';

/** 多行文案（逐行存储，渲染时 join）。 */
const linesShape = Shape.arrayOf(Shape.isString);

/** `defaults/harness-texts.json` 的声明式形状（缺键/错型 fail-closed）。 */
const harnessTextsShape = Shape.objectOf({
  prompts: Shape.objectOf({
    codingAgent: linesShape,
    environmentWin32: linesShape,
    environmentPosix: linesShape,
  }),
  loopNudges: Shape.objectOf({
    'exact-repeat': Shape.isString,
    cycle: Shape.isString,
    'wall-clock': Shape.isString,
    'soft-deadline': Shape.isString,
    'redundant-result': Shape.isString,
    'edit-oscillation': Shape.isString,
    'edit-thrash': Shape.isString,
  }),
  completion: Shape.objectOf({
    vrrStop: linesShape,
    gateBlocked: linesShape,
    reviewBlocked: linesShape,
    reviewAdvisory: linesShape,
    unverified: Shape.isString,
    todoNudge: Shape.isString,
    todoNudgeGates: Shape.isString,
  }),
  planning: Shape.objectOf({ directive: linesShape }),
  resume: Shape.objectOf({
    guidance: linesShape,
    completedSuffix: Shape.isString,
  }),
  checklist: Shape.objectOf({
    lastFailure: linesShape,
    verifyTimeout: Shape.isString,
    verifyFailed: Shape.isString,
    notPassed: linesShape,
    noOutput: Shape.isString,
  }),
  agent: Shape.objectOf({ turnFailure: Shape.isString }),
  guardian: Shape.objectOf({
    systemRule: linesShape,
    requestIntro: Shape.isString,
    requestOutro: Shape.isString,
    toolLine: Shape.isString,
    targetLine: Shape.isString,
    argsLine: Shape.isString,
    argsUnserializable: Shape.isString,
    argsUnrenderable: Shape.isString,
    argsTruncated: Shape.isString,
    neutralizedDelimiter: Shape.isString,
  }),
  goal: Shape.objectOf({
    checkerSystem: Shape.isString,
    checkerUser: Shape.isString,
    evidenceSection: Shape.isString,
    noProgress: Shape.isString,
    mechanicalFailure: Shape.isString,
  }),
  memory: Shape.objectOf({
    extractPrompt: Shape.isString,
    toolOutputOmitted: Shape.isString,
  }),
  review: Shape.objectOf({
    systemPrompt: Shape.isString,
    userPrompt: Shape.isString,
    testsMissing: Shape.isString,
    noFindings: Shape.isString,
    findingsHeader: Shape.isString,
    findingItem: Shape.isString,
    suggestionSuffix: Shape.isString,
    missingEvidence: Shape.isString,
    emptyInput: Shape.isString,
    unparsable: Shape.isString,
  }),
  context: Shape.objectOf({
    messageTrimmed: Shape.isString,
    toolResultTrimmed: Shape.isString,
  }),
  runtime: Shape.objectOf({
    budgetExceededNotice: Shape.isString,
    stepRetryNotice: Shape.isString,
    softBudgetNotice: Shape.isString,
    hardBudgetNotice: Shape.isString,
    outputTruncatedNotice: Shape.isString,
    continuationPrompt: Shape.isString,
    contextOverflowNotice: Shape.isString,
    modelOverloadNotice: Shape.isString,
    unknownToolError: Shape.isString,
    poisonToolNotice: Shape.isString,
    finalizeHandoffPrompt: Shape.isString,
    outputTruncatedExhausted: Shape.isString,
    provenanceGuardReject: Shape.isString,
    toolGateException: Shape.isString,
    toolArgsParseFailed: Shape.isString,
    toolExecutionError: Shape.isString,
    resourceLockCancelled: Shape.isString,
    resourceLockFailed: Shape.isString,
    rollbackNote: Shape.isString,
  }),
});

/** 从形状守卫提取已收窄类型。 */
type InferShape<C> = C extends (value: unknown) => value is infer T ? T : never;

/** 已校验的 harness 文案数据。 */
export type HarnessTextsData = InferShape<typeof harnessTextsShape>;

/** 循环纠偏文案键（与 LoopViolationKind 同名）。 */
export type LoopNudgeKey = keyof HarnessTextsData['loopNudges'];

/** 完成闸门文案键。 */
export type CompletionTextKey = keyof HarnessTextsData['completion'];

/** 收尾检查清单文案键。 */
export type ChecklistTextKey = keyof HarnessTextsData['checklist'];

/** Guardian 审查提示文案键。 */
export type GuardianTextKey = keyof HarnessTextsData['guardian'];

/** 目标达成评审文案键。 */
export type GoalTextKey = keyof HarnessTextsData['goal'];

/** 长期记忆蒸馏文案键。 */
export type MemoryTextKey = keyof HarnessTextsData['memory'];

/** 独立 diff 审查文案键。 */
export type ReviewTextKey = keyof HarnessTextsData['review'];

/** 上下文裁剪提示文案键。 */
export type ContextTextKey = keyof HarnessTextsData['context'];

/** 运行期注入提示文案键。 */
export type RuntimeTextKey = keyof HarnessTextsData['runtime'];

/**
 * 内核固定文案目录（`defaults/harness-texts.json`）。
 *
 * 收录模型可见的固定文案：系统提示、失控纠偏、完成闸门回灌、规划要求、续跑引导。
 * 文案改数据不改代码；缺文件/错形状一律抛错，不静默退化为空提示。
 */
export class HarnessTexts {
  private constructor() {}

  /** 已校验数据（进程内只读一次）。 */
  private static data: HarnessTextsData | undefined;

  /** 取文案目录（首次读盘并校验）。 */
  public static load(): HarnessTextsData {
    if (HarnessTexts.data !== undefined) {
      return HarnessTexts.data;
    }
    const raw = builtinDefaults.json('harness-texts');
    if (!harnessTextsShape(raw)) {
      throw new Error(
        '内建文案数据形状不符：defaults/harness-texts.json（缺键/错型）。' +
          '请按 prompts / loopNudges / completion / planning / resume / checklist / agent / guardian / goal / memory / review / context / runtime 十三段补齐。',
      );
    }
    HarnessTexts.data = raw;
    return raw;
  }

  /** 编码 Agent 常驻提示。 */
  public static codingAgent(platform: string, shell: string): string {
    const data = HarnessTexts.load();
    return HarnessTexts.render(data.prompts.codingAgent, {
      environmentSection: HarnessTexts.environment(platform, shell),
    });
  }

  /** 运行环境段（按平台方言）。 */
  public static environment(platform: string, shell: string): string {
    const data = HarnessTexts.load();
    const lines =
      platform === 'win32' ? data.prompts.environmentWin32 : data.prompts.environmentPosix;
    return HarnessTexts.render(lines, { platform, shell });
  }

  /** 失控纠偏文案。 */
  public static loopNudge(kind: LoopNudgeKey): string {
    return HarnessTexts.load().loopNudges[kind];
  }

  /** 完成闸门文案（多行模板）。 */
  public static completion(key: CompletionTextKey, values: Record<string, string>): string {
    const value = HarnessTexts.load().completion[key];
    return Array.isArray(value)
      ? HarnessTexts.render(value, values)
      : HarnessTexts.replace(value, values);
  }

  /** 复杂任务规划要求。 */
  public static planningDirective(why: string): string {
    return HarnessTexts.render(HarnessTexts.load().planning.directive, { why });
  }

  /** 续跑引导。 */
  public static resumeGuidance(suffix: string): string {
    return HarnessTexts.render(HarnessTexts.load().resume.guidance, { suffix });
  }

  /** 已成功写类调用清单后缀。 */
  public static completedSuffix(list: string): string {
    if (list === '') return '';
    return HarnessTexts.replace(HarnessTexts.load().resume.completedSuffix, { list });
  }

  /** 收尾检查清单文案（多行模板）。 */
  public static checklist(key: ChecklistTextKey, values: Record<string, string>): string {
    const value = HarnessTexts.load().checklist[key];
    return Array.isArray(value)
      ? HarnessTexts.render(value, values)
      : HarnessTexts.replace(value, values);
  }

  /** Agent 失败留痕文案。 */
  public static turnFailure(message: string): string {
    return HarnessTexts.replace(HarnessTexts.load().agent.turnFailure, { message });
  }

  /** Guardian 审查提示文案（多行模板逐行 join；单行模板直接替换）。 */
  public static guardian(key: GuardianTextKey, values: Record<string, string> = {}): string {
    const value = HarnessTexts.load().guardian[key];
    return Array.isArray(value)
      ? HarnessTexts.render(value, values)
      : HarnessTexts.replace(value, values);
  }

  /** 目标达成评审文案。 */
  public static goal(key: GoalTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().goal[key], values);
  }

  /** 长期记忆蒸馏文案。 */
  public static memory(key: MemoryTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().memory[key], values);
  }

  /** 独立 diff 审查文案。 */
  public static review(key: ReviewTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().review[key], values);
  }

  /** 上下文裁剪提示文案。 */
  public static context(key: ContextTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().context[key], values);
  }

  /** 运行期注入提示文案。 */
  public static runtime(key: RuntimeTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().runtime[key], values);
  }

  /** 逐行拼接并替换模板变量。 */
  private static render(lines: readonly string[], values: Record<string, string>): string {
    return HarnessTexts.replace(lines.join('\n'), values);
  }

  /** 替换 `{name}` 占位符（未提供的变量原样保留）。 */
  private static replace(text: string, values: Record<string, string>): string {
    return text.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/gu, (match, name: string) =>
      Object.hasOwn(values, name) ? (values[name] ?? match) : match,
    );
  }
}
