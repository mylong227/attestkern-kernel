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
  planning: Shape.objectOf({
    directive: linesShape,
    reasonLongText: Shape.isString,
    reasonMultiFile: Shape.isString,
    reasonSequence: Shape.isString,
    reasonBullets: Shape.isString,
    reasonFallback: Shape.isString,
  }),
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
    runnerFirstPrompt: Shape.isString,
    runnerIterationPrompt: Shape.isString,
  }),
  memory: Shape.objectOf({
    extractPrompt: Shape.isString,
    toolOutputOmitted: Shape.isString,
    primerMarker: Shape.isString,
    primerHeader: Shape.isString,
    factLine: Shape.isString,
    topicSuffix: Shape.isString,
    untrustedLabel: Shape.isString,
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
    fallbackGoal: Shape.isString,
  }),
  context: Shape.objectOf({
    messageTrimmed: Shape.isString,
    toolResultTrimmed: Shape.isString,
    rollbackFallbackNote: Shape.isString,
    diffTruncated: Shape.isString,
    spillNotice: Shape.isString,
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
    watchdogTimeout: Shape.isString,
    toolFailurePrefix: Shape.isString,
    interruptedToolMessage: Shape.isString,
    interruptedToolSuffix: Shape.isString,
    deferredToolsNotice: Shape.isString,
    deferredToolsMore: Shape.isString,
    compactionNotice: Shape.isString,
    sandboxDenialPrefix: Shape.isString,
  }),
  workflow: Shape.objectOf({
    primeHeader: Shape.isString,
    primeStep: Shape.isString,
    stepContextHeader: Shape.isString,
    dependencyBlock: Shape.isString,
    noUpstreamOutput: Shape.isString,
    upstreamIsolated: Shape.isString,
    incompleteTruncated: Shape.isString,
    incompleteAborted: Shape.isString,
    incompleteVerifyFailed: Shape.isString,
    incompleteUnverified: Shape.isString,
  }),
  compaction: Shape.objectOf({
    previousSection: Shape.isString,
    goalSection: Shape.isString,
    historySection: Shape.isString,
    emptyNote: Shape.isString,
    excerptPrefix: Shape.isString,
    truncationSuffix: Shape.isString,
    ledgerSection: Shape.isString,
    ledgerLine: Shape.isString,
    ledgerFailedSuffix: Shape.isString,
    ledgerNoArgs: Shape.isString,
    toolFailureMarker: Shape.isString,
  }),
  longHorizon: Shape.objectOf({
    primerTitle: Shape.isString,
    titleSuffix: Shape.isString,
    primerProgress: Shape.isString,
    primerNextAllDone: Shape.isString,
    primerVerify: Shape.isString,
    primerVerifyUnset: Shape.isString,
    primerStateFiles: Shape.isString,
  }),
  syntheticMessages: Shape.objectOf({
    turnDiffPrefix: Shape.isString,
    toolAttachmentPrefix: Shape.isString,
    systemNotePrefix: Shape.isString,
  }),
  probe: Shape.objectOf({
    basicPrompt: Shape.isString,
    toolCallingPrompt: Shape.isString,
    parallelToolsPrompt: Shape.isString,
    jsonOutputPrompt: Shape.isString,
    reasoningEffortPrompt: Shape.isString,
    streamingPrompt: Shape.isString,
    weatherToolDescription: Shape.isString,
    cityParamDescription: Shape.isString,
    timeToolDescription: Shape.isString,
    dateToolDescription: Shape.isString,
  }),
  evolution: Shape.objectOf({
    rlvrPrompt: Shape.isString,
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

/** 规划判定原因文案键（不含多行的 directive 模板）。 */
export type PlanningTextKey = Exclude<keyof HarnessTextsData['planning'], 'directive'>;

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

/** 工作流注入文案键。 */
export type WorkflowTextKey = keyof HarnessTextsData['workflow'];

/** 压缩重建文案键。 */
export type CompactionTextKey = keyof HarnessTextsData['compaction'];

/** 长时程 primer 文案键。 */
export type LongHorizonTextKey = keyof HarnessTextsData['longHorizon'];

/** 合成 user 消息前缀键。 */
export type SyntheticMessagesTextKey = keyof HarnessTextsData['syntheticMessages'];

/** 能力探针文案键。 */
export type ProbeTextKey = keyof HarnessTextsData['probe'];

/** 进化（RLVR）文案键。 */
export type EvolutionTextKey = keyof HarnessTextsData['evolution'];

/**
 * 内核固定文案目录（`defaults/harness-texts.json`）。
 *
 * 收录**模型可见**的固定文案（19 段）：系统提示、纠偏、完成闸门、规划、续跑、收尾清单、
 * Guardian 审查、目标评审、记忆抽取、diff 审查、上下文裁剪、运行期提示、工作流注入、压缩
 * 重建、长时程 primer、合成消息前缀、能力探针、RLVR 生成等。文案改数据不改代码；
 * 缺文件/错形状一律抛错，不静默退化为空提示。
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
          '请按 prompts / loopNudges / completion / planning / resume / checklist / agent / guardian / goal / memory / review / context / runtime / workflow / compaction / longHorizon / syntheticMessages / probe / evolution 十九段补齐。',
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

  /** 复杂任务判定原因文案。 */
  public static planningReason(key: PlanningTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().planning[key], values);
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

  /** 工作流注入文案。 */
  public static workflow(key: WorkflowTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().workflow[key], values);
  }

  /** 压缩重建文案。 */
  public static compaction(key: CompactionTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().compaction[key], values);
  }

  /** 长时程 primer 文案。 */
  public static longHorizon(key: LongHorizonTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().longHorizon[key], values);
  }

  /** 合成 user 消息前缀。 */
  public static syntheticMessages(key: SyntheticMessagesTextKey): string {
    return HarnessTexts.load().syntheticMessages[key];
  }

  /** 能力探针文案。 */
  public static probe(key: ProbeTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().probe[key], values);
  }

  /** 进化（RLVR）文案。 */
  public static evolution(key: EvolutionTextKey, values: Record<string, string> = {}): string {
    return HarnessTexts.replace(HarnessTexts.load().evolution[key], values);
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
