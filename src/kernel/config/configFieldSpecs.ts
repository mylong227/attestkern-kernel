import { MODEL_ADAPTER_IDS } from '../../contracts/ports/model/modelAdapterId/modelAdapterIds.ts';
import { REASONING_EFFORTS } from '../../contracts/ports/model/reasoningEffort.ts';
import { Shape } from '../util/shapeGuard/shape.ts';

/** 出口配置的结构守卫；跨字段端口约束由消费端复核。 */
export const NETWORK_EGRESS_SHAPE = Shape.objectOf({
  allowedHosts: Shape.arrayOf(Shape.isString), allowedPorts: Shape.optional(Shape.arrayOf(Shape.isInteger)),
  mode: Shape.optional(Shape.literal('guard', 'proxy', 'blocked')), proxyPort: Shape.optional(Shape.isInteger),
  blockPrivateRanges: Shape.optional(Shape.isBoolean),
  idleTimeoutMs: Shape.optional(Shape.isInteger), proxyToken: Shape.optional(Shape.matching(/^[a-f0-9]{64}$/)),
  injectCredentials: Shape.optional(Shape.recordOf(Shape.recordOf(Shape.matching(/^[^\r\n]*$/)))),
});

/** 标准配置项及其允许值集合（用于枚举校验与未知 key 拦截）。 */
export const ENUM_VALUES: Readonly<Record<string, readonly string[]>> = {
  // 适配器白名单来自端口层的唯一清单（`ports/model/modelAdapterId.ts`）——此前这里手写一份，
  // 且曾漏掉 `llamacpp`（`FileConfig` 类型与 CLI 枚举都早已包含它）⇒ 配置文件里写
  // `"modelAdapter": "llamacpp"` 被判非法（声明支持、校验拒绝），与 approval 的 'plan' 同型。
  // 直接展开清单后，这类漂移在编译期即不可发生。
  modelAdapter: [...MODEL_ADAPTER_IDS],
  storageAdapter: ['memory', 'jsonl', 'sqlite'],
  // 'plan' 是只读规划模式（写类工具一律拒绝）：`--approval plan` 与 `FileConfig.approval` 早已支持，
  // 且运行时确有处理（cliBuildConfig 的 planMode 分支、agentRuntimeHost 的 'plan' 覆盖），
  // 但**校验白名单漏了它** ⇒ 配置文件里写 "approval": "plan" 会被判非法（声明支持、校验拒绝）。
  // 2026-09-19 修正：与 CLI 枚举（cliEnums.APPROVALS）和 FileConfig 类型三处对齐。
  approval: ['auto', 'deny', 'rules', 'guardian', 'ask', 'plan'],
  // 推理强度档位是厂商相关的（#B6 扩展，2026-09-08）：DeepSeek 7 档 / OpenAI 5 档 / Anthropic 空。
  // 此处列并集作为"全局合法值"，保证用户在不同厂商切换时旧配置不爆 configLayer；
  // 具体厂商的合法值由 openaiCompatibleModel.bodyOf 在拼 wire 时再次校验，
  // 不在该厂商列表里的值会被清空（避免端点 400 "unknown variant"）。
  reasoning: [...REASONING_EFFORTS],
  sandbox: [
    'passthrough',
    'policy',
    'restricted',
    'windows-native',
    'landlock',
    'seatbelt',
    'bwrap',
    'unshare',
    'wsl-bwrap',
    // P2-2：容器沙箱（可选档、非默认；运行时/镜像由外部安装，缺任一即 fail-closed）。
    'container',
  ],
  escalation: ['deny', 'ask', 'auto'],
  elevatedSandbox: ['passthrough', 'policy', 'restricted'],
  // 界面语言（Web UI 设置「外观」栏切换，随配置落用户级 attestkern.json）。
  locale: ['zh', 'en'],
  // 聊天模式（Web UI 设置「常规」栏切换）：queue=任务中发送排队 / steer=插话或开新任务。
  chatMode: ['queue', 'steer'],
  // P5：成本预算耗尽行为（'fail' 硬阻断 / 'warn' 软预算仅观测）。
  costBudgetOnExceed: ['fail', 'warn'],
};

/** 允许的字符串字段（非枚举、非数字）。 */
export const STRING_FIELDS: ReadonlySet<string> = new Set([
  'baseUrl',
  'apiKey',
  'apiKeyDpapi',
  'model',
  'storageDir',
  'workspace',
  'pluginProfile',
  'extends',
]);

/** 允许的数字字段。 */
export const NUMBER_FIELDS: ReadonlySet<string> = new Set([
  'maxSteps',
  'modelCircuitBreakerThreshold',
  'modelCircuitBreakerOpenMs',
  // P5：成本预算（USD）与软阈值比例（相对硬预算，0<r≤1）。
  'costBudgetUsd',
  'turnCostEnvelopeUsd',
  'costBudgetSoftRatio',
]);

/** 允许 **0** 的数值字段（0 有明确语义，不是「没配」）。 */
export const ZERO_ALLOWED_FIELDS: ReadonlySet<string> = new Set(['maxSteps']);

/** 允许的布尔字段。 */
export const BOOLEAN_FIELDS: ReadonlySet<string> = new Set([
  'longTermMemoryEncryption',
  'longTermMemoryGovernance',
  'modelCircuitBreaker',
  // R1 挂起协议声明式开关（approvalSuspend=true 时审批超时挂起而非 deny）。
  'approvalSuspend',
]);
