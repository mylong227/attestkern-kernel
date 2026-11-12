import { Shape } from './shapeGuard.ts';
import { TextCatalog } from './textCatalog.ts';
import { BootstrapTexts } from './bootstrapTexts.ts';

/**
 * 用户可见**报告文案**目录（`defaults/report-texts.json`）。
 *
 * 收录 doctor / 信任闸 / 能力探针直接打印给人的固定文案：
 *  - `sandboxCapability`：沙箱后端能力表（依据 / 补救 / 表头）；
 *  - `workspaceTrust`：未信任工作区的忽略清单与摘要；
 *  - `modelProbe`：模型能力卡的标题、证据与结论。
 *
 * 为什么不塞进 `harness-texts.json`：那份是**模型提示词**（会进上下文），本份是**人读报告**
 * （只在 CLI/审计出口出现）。分开后改提示词不会误伤报告，反之亦然；两者共用
 * {@link TextCatalog} 的加载与模板渲染。
 */
const reportTextsShape = Shape.objectOf({
  sandboxCapability: Shape.objectOf({
    tableTitle: Shape.isString,
    separator: Shape.isString,
    reachable: Shape.isString,
    unreachable: Shape.isString,
    hint: Shape.isString,
    actionable: Shape.isString,
    actionableLine: Shape.isString,
    passthroughBasis: Shape.isString,
    passthroughActionable: Shape.isString,
    policyBasis: Shape.isString,
    restrictedBasis: Shape.isString,
    restrictedActionable: Shape.isString,
    elevationYes: Shape.isString,
    elevationNo: Shape.isString,
    windowsOnlyBasis: Shape.isString,
    windowsReadyBasis: Shape.isString,
    windowsMissingBasis: Shape.isString,
    windowsBuildActionable: Shape.isString,
    landlockActionable: Shape.isString,
    osOtherPlatformBasis: Shape.isString,
    osOtherPlatformActionable: Shape.isString,
    osMissingBasis: Shape.isString,
    osReadyBasis: Shape.isString,
    installSeatbelt: Shape.isString,
    installBwrap: Shape.isString,
    installUnshare: Shape.isString,
    installWslBwrap: Shape.isString,
    containerMissingBasis: Shape.isString,
    containerMissingActionable: Shape.isString,
    containerReadyBasis: Shape.isString,
    containerHonestyActionable: Shape.isString,
  }),
  workspaceTrust: Shape.objectOf({
    tag: Shape.isString,
    granted: Shape.isString,
    trustedFloorHeader: Shape.isString,
    untrustedHeader: Shape.isString,
    entry: Shape.isString,
    reasonPolicyFloor: Shape.isString,
    reasonUntrusted: Shape.isString,
    retryHint: Shape.isString,
    recordHint: Shape.isString,
    writeFailed: Shape.isString,
    unreadable: Shape.isString,
    unknownVersion: Shape.isString,
    corrupt: Shape.isString,
    summaryMcpServers: Shape.isString,
    summaryMcpServersNames: Shape.isString,
    summaryProviderKeys: Shape.isString,
    summaryProviderKeysDeclared: Shape.isString,
    summaryProviderKeysDpapi: Shape.isString,
    summaryProviderPresets: Shape.isString,
    summaryPermission: Shape.isString,
    summarySsrfPolicy: Shape.isString,
    summaryRbac: Shape.isString,
    summaryCapability: Shape.isString,
    summarySkills: Shape.isString,
    summaryModelRouter: Shape.isString,
    summaryDecisionEngine: Shape.isString,
    summaryEvolutionRlvr: Shape.isString,
    summaryLongTermMemoryKeyFile: Shape.isString,
    summaryStorageDir: Shape.isString,
    summaryMedia: Shape.isString,
    summaryWorkspace: Shape.isString,
    summaryWorkspaces: Shape.isString,
    summaryCostBudgetUsd: Shape.isString,
    summaryTurnCostEnvelopeUsd: Shape.isString,
    summaryCostBudgetSoftRatio: Shape.isString,
    summaryCostBudgetOnExceed: Shape.isString,
    summaryModelCircuitBreaker: Shape.isString,
    summaryModelCircuitBreakerThreshold: Shape.isString,
    summaryModelCircuitBreakerOpenMs: Shape.isString,
    summaryLongTermMemoryEncryption: Shape.isString,
    summaryPlugin: Shape.isString,
    summaryCalibratedAutonomy: Shape.isString,
    summaryLongTermMemoryGovernance: Shape.isString,
    summaryLimits: Shape.isString,
  }),
  modelProbe: Shape.objectOf({
    cardTitle: Shape.isString,
    row: Shape.isString,
    passMark: Shape.isString,
    unsupportedMark: Shape.isString,
    errorMark: Shape.isString,
    failMark: Shape.isString,
    okConclusion: Shape.isString,
    failConclusion: Shape.isString,
    titleBasic: Shape.isString,
    titleToolCalling: Shape.isString,
    titleParallelTools: Shape.isString,
    titleJsonOutput: Shape.isString,
    titleReasoningEffort: Shape.isString,
    titleStreaming: Shape.isString,
    detailBasicEmpty: Shape.isString,
    detailBasicEvidence: Shape.isString,
    detailToolCallingMissing: Shape.isString,
    detailToolCallingCalled: Shape.isString,
    detailParallelOk: Shape.isString,
    detailParallelPartial: Shape.isString,
    namesNone: Shape.isString,
    detailJsonUnparsable: Shape.isString,
    detailJsonParsed: Shape.isString,
    detailReasoningEmpty: Shape.isString,
    detailReasoningAccepted: Shape.isString,
    detailStreamingUnsupported: Shape.isString,
    detailStreamingEmpty: Shape.isString,
    detailStreamingJoined: Shape.isString,
  }),
});

/** 从形状守卫提取已收窄类型。 */
type InferShape<C> = C extends (value: unknown) => value is infer T ? T : never;

/** 已校验的报告文案数据。 */
export type ReportTextsData = InferShape<typeof reportTextsShape>;

/** 沙箱能力表文案键。 */
export type SandboxCapabilityTextKey = keyof ReportTextsData['sandboxCapability'];

/** 工作区信任报告文案键。 */
export type WorkspaceTrustTextKey = keyof ReportTextsData['workspaceTrust'];

/** 模型能力卡文案键。 */
export type ModelProbeTextKey = keyof ReportTextsData['modelProbe'];

/** 报告文案目录：纯静态，键类型由 schema 推导（拼错键在编译期报错）。 */
export class ReportTexts {
  private constructor() {}

  /** 取已校验数据（首次读盘并校验；复用统一缓存的失败语义）。 */
  public static load(): ReportTextsData {
    return TextCatalog.load(
      'report-texts',
      reportTextsShape,
      BootstrapTexts.get('reportTexts.shapeHint'),
    );
  }

  /** 沙箱后端能力表文案。 */
  public static sandboxCapability(
    key: SandboxCapabilityTextKey,
    values: Record<string, string> = {},
  ): string {
    return TextCatalog.replace(ReportTexts.load().sandboxCapability[key], values);
  }

  /** 工作区信任报告文案。 */
  public static workspaceTrust(
    key: WorkspaceTrustTextKey,
    values: Record<string, string> = {},
  ): string {
    return TextCatalog.replace(ReportTexts.load().workspaceTrust[key], values);
  }

  /** 模型能力卡文案。 */
  public static modelProbe(key: ModelProbeTextKey, values: Record<string, string> = {}): string {
    return TextCatalog.replace(ReportTexts.load().modelProbe[key], values);
  }
}
