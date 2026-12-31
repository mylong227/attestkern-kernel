import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { ConfigSnapshotComposer } from '../composition/configSnapshotComposer.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { ConfigError } from '../../contracts/errors/configError.ts';
import { MOCK_ADAPTER_ID } from '../adapters/model/install/routing.ts';
import { ConfigSliceFieldGuard } from '../config/configError/configSliceFieldGuard.ts';
import { turnLimitsSlice } from '../config/slices/turnLimitsSlice.ts';
import { ConfigValidation } from '../config/configError/configValidation.ts';
import type { FileConfig } from '../config/configFile.ts';

const nonBlank = Shape.matching(/\S/u);
const strings = Shape.arrayOf(Shape.isString);
const isCallable = (value: unknown): boolean => typeof value === 'function';
const port = (method: string) => (value: unknown): boolean => Shape.isObject(value) && isCallable(value[method]);
const lspServer = Shape.objectOf({
  serverCommand: Shape.isString, serverArgs: Shape.optional(strings), rootUri: Shape.optional(Shape.isString),
});
const identity = Shape.objectOf({
  privateKeyPkcs8Base64: Shape.optional(Shape.isString), agentRuntimeId: Shape.optional(Shape.isString),
});
const skill = Shape.objectOf({ name: Shape.isString, description: Shape.isString, instructions: Shape.isString });
const extraTools = (value: unknown): boolean => Array.isArray(value) && value.every(
  tool => Shape.isObject(tool) && Shape.isObject(tool.definition) && isCallable(tool.handler),
);

// SDK 允许端口实例。文件同形段复用原校验器，迁移字段只由切片解析。
const fields = {
  workspaceRoot: nonBlank,
  maxSteps: 'slice',
  turnTokenBudget: 'slice',
  toolCallTimeoutMs: 'slice',
  model: port('generate'),
  fallbackModel: port('generate'),
  unconfiguredModel: isCallable,
  storage: port('load'),
  approvals: port('decide'),
  riskAcknowledgement: Shape.literal('unsafe-adapter-combination'),
  reasoning: 'slice',
  sandbox: port('check'),
  events: port('emit'),
  tools: port('execute'),
  mcpServers: 'section',
  extraTools,
  compactionMaxTokens: 'slice',
  compactionKeepRecent: 'slice',
  compactionDeterministicShrink: 'slice',
  nativeTokenAccounting: 'slice',
  spill: port('spill'),
  spillAdapter: 'slice',
  spillDir: Shape.isString,
  spillMaxInlineBytes: 'slice',
  spillPreviewBytes: 'slice',
  spillMaxFiles: 'slice',
  workers: port('register'),
  subagentMaxDepth: 'slice',
  subagentConcurrency: 'slice',
  subagentMaxSteps: 'slice',
  subagentTree: port('link'),
  fragments: strings,
  native: 'slice',
  planMode: 'slice',
  userResponder: port('ask'),
  todo: port('list'),
  plan: port('write'),
  deferredTools: 'slice',
  retrieval: port('search'),
  escalation: port('decide'),
  elevatedSandbox: port('check'),
  approvalCache: 'slice',
  approvalCacheMaxEntries: 'slice',
  permission: 'slice',
  approvalSuspend: 'slice',
  modelRouter: 'slice',
  providerPresets: 'section',
  modelRetry: 'slice',
  modelRetryMaxAttempts: 'slice',
  modelRetryBaseDelayMs: 'slice',
  modelCircuitBreaker: 'slice',
  modelCircuitBreakerThreshold: 'slice',
  modelCircuitBreakerOpenMs: 'slice',
  agentIdentity: identity,
  turnDiff: 'slice',
  auditRecords: 'slice',
  auditPrincipal: Shape.isString,
  ctaMode: 'slice',
  ctaStepUp: port('authorize'),
  effectJournal: 'slice',
  mcpTasks: port('create'),
  mcpCta: port('verify'),
  delegation: Shape.isObject,
  delegationSigner: port('sign'),
  delegationPrincipal: Shape.isString,
  delegationTrust: Shape.isObject,
  delegationRevocations: port('isRevoked'),
  delegationUsage: Shape.isObject,
  longTermMemory: port('remember'),
  longTermMemoryPath: Shape.isString,
  longTermMemoryGovernance: 'slice',
  longTermMemoryScope: 'slice',
  memoryConsolidate: 'slice',
  memoryConsolidateMaxFacts: 'slice',
  memoryIncludeToolOutput: 'slice',
  longTermMemoryEncryption: 'slice',
  longTermMemoryKeyFile: Shape.isString,
  costBudgetUsd: 'slice',
  toolCache: 'slice',
  turnCostEnvelopeUsd: 'slice',
  routePricing: 'slice',
  costBudgetOnExceed: 'slice',
  costBudgetSoftRatio: 'slice',
  goalMaxIterations: 'slice',
  lspServer,
  live: port('onToolInput'),
  evolution: port('evaluate'),
  evolutionRlvr: 'slice',
  promptInjectionGuard: 'slice',
  capflow: 'slice',
  retrievalContext: 'slice',
  semanticRecall: 'slice',
  contextPolicy: 'slice',
  promptInjectionGuardWeakPolicy: 'slice',
  promptInjectionGuardThresholds: 'slice',
  selfVerify: 'slice',
  decisionEngine: 'slice',
  decisionEnginePort: port('decide'),
  authZenPolicy: Shape.isObject,
  skills: Shape.arrayOf(skill),
  allowWorkspaceSkills: 'slice',
  media: 'slice',
  plugin: 'slice',
  capability: 'slice',
  ssrfPolicy: 'slice',
  limits: 'slice',
  interjection: 'section',
  calibratedAutonomy: 'slice',
  rbac: 'slice',
  // 两个启动入口在生成快照时共用完整的遥测端口检查。
  runtimeTelemetry: 'port',
} satisfies Record<keyof AttestConfig, ((value: unknown) => boolean) | 'section' | 'slice' | 'port'>;

/** JavaScript 宿主输入只接受 AttestConfig 自身声明的可写字段。 */
export class AttestConfigInput {
  /** 快捷入口只接收两个宿主选项，值仍由原启动配置链校验。 */
  public fromShortcut(model: string, options: Pick<AttestKernelInput, 'workspaceRoot' | 'maxSteps'> = {}): AttestKernelInput {
    if (!Shape.isObject(options) || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) {
      throw new ConfigError('快捷入口需要普通选项对象');
    }
    for (const key of Reflect.ownKeys(options)) {
      if (key !== 'workspaceRoot' && key !== 'maxSteps') throw new ConfigError(`快捷入口含未知选项 "${String(key)}"`);
    }
    if (options.workspaceRoot !== undefined && !nonBlank(options.workspaceRoot)) {
      throw new ConfigError('workspaceRoot 必须是非空字符串');
    }
    return {
      model: model.trim() === MOCK_ADAPTER_ID ? undefined : model,
      workspaceRoot: options.workspaceRoot, maxSteps: options.maxSteps,
    };
  }

  public resolve(input: AttestKernelInput, env: Readonly<NodeJS.ProcessEnv>) {
    const keys = {
      workspaceRoot: true, model: true, providerPresets: true, storage: true, approvals: true,
      riskAcknowledgement: true, sandbox: true, minimumIsolation: true, maxSteps: true, config: true,
      workbench: true, mcpServers: true, mcp: true, mcpServe: true, telemetry: true, receipts: true,
    } satisfies Record<keyof AttestKernelInput, true>;
    for (const key of Reflect.ownKeys(input)) {
      if (!Object.hasOwn(keys, key)) throw new ConfigError(`SDK 含未知的配置项 "${String(key)}"`);
    }
    if (!Object.hasOwn(input, 'minimumIsolation') && input.minimumIsolation !== undefined) {
      throw new ConfigError('minimumIsolation 必须由宿主直接声明');
    }
    const supplied = this.read(input.config);
    const hostSteps = input.maxSteps;
    // 被宿主覆盖的配置仍须合法。实际采用的值只在启动快照中校验。
    if (hostSteps !== undefined && supplied.maxSteps !== undefined) {
      ConfigSliceFieldGuard.parse(turnLimitsSlice.schema, { maxSteps: supplied.maxSteps });
    }
    const configPart = ConfigSnapshotComposer.copy({
      ...supplied,
      ...(input.providerPresets === undefined ? {} : { providerPresets: input.providerPresets }),
      ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
      ...(input.approvals === undefined ? {} : { approvals: input.approvals }),
      ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
      riskAcknowledgement: input.riskAcknowledgement ?? supplied.riskAcknowledgement,
    });
    const selectedSteps = hostSteps === undefined ? configPart.maxSteps : hostSteps;
    const maxSteps = ConfigSnapshotComposer.maxSteps(selectedSteps, env);
    return {
      configPart, maxSteps,
      sources: {
        maxSteps: hostSteps !== undefined ? 'host' : supplied.maxSteps !== undefined ? 'config'
          : env[ENV.maxSteps]?.trim() ? 'env' : 'default',
        ctaMode: supplied.ctaMode === undefined ? 'default' : 'config',
        auditRecords: supplied.auditRecords === undefined ? 'default' : 'config',
        effectJournal: supplied.effectJournal === undefined ? 'default' : 'config',
        intentPolicy: env[ENV.intentPolicy] === undefined ? 'default' : 'env',
      },
    };
  }

  private read(input: Partial<AttestConfig> | undefined): Partial<AttestConfig> {
    if (input === undefined) return {};
    if (!Shape.isObject(input) || ![null, Object.prototype].includes(Object.getPrototypeOf(input))) {
      throw new ConfigError('config 必须是配置对象');
    }
    for (const key of Reflect.ownKeys(input)) {
      if (typeof key !== 'string' || !Object.hasOwn(fields, key) || !Object.prototype.propertyIsEnumerable.call(input, key)) {
        throw new ConfigError(`config 含未知或不可枚举的配置项 "${String(key)}"`);
      }
    }
    const values = { ...input };
    const sections: FileConfig = {};
    for (const key of Object.keys(values) as (keyof AttestConfig)[]) {
      const value = values[key];
      if (value === undefined) continue;
      const check = fields[key];
      if (value === null || (typeof check === 'function' && !check(value))) {
        throw new ConfigError(`config.${key} 类型或取值非法`);
      }
      if (check === 'section') Object.assign(sections, { [key]: value });
    }
    ConfigValidation.validateSections(sections);
    return values;
  }
}
