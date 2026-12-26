import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { ConfigSnapshotComposer } from '../composition/configSnapshotComposer.ts';
import { CONTENT_TRUST_TIERS } from '../../contracts/ports/security/trustTier.ts';
import { REASONING_EFFORTS } from '../../contracts/ports/model/reasoningEffort.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { EnforcementModeResolver } from '../core/turn/enforcementModeResolver.ts';
import { ConfigError } from '../../contracts/errors/configError.ts';
import { ConfigFieldGuard } from '../config/configError/configFieldGuard.ts';
import { ConfigValidation } from '../config/configError/configValidation.ts';
import type { FileConfig } from '../config/configFile.ts';

const count = (value: unknown): value is number => Shape.isNonNegativeInt(value) && Number.isSafeInteger(value);
const positive = (value: unknown): value is number => count(value) && value > 0;
const nonBlank = Shape.matching(/\S/u);
const strings = Shape.arrayOf(Shape.isString);
const mode = Shape.literal(...EnforcementModeResolver.MODES);
const isCallable = (value: unknown): boolean => typeof value === 'function';
const port = (method: string) => (value: unknown): boolean => Shape.isObject(value) && isCallable(value[method]);
const thresholds = (value: unknown): boolean => Shape.isObject(value) && Object.entries(value).every(
  ([tier, limit]) => CONTENT_TRUST_TIERS.some(name => name === tier) && positive(limit),
);
const selfVerify = Shape.objectOf({
  enabled: Shape.isBoolean, command: Shape.optional(Shape.isString), cooldownMs: Shape.optional(count),
  maxRunsPerSession: Shape.optional(count), timeoutMs: Shape.optional(count),
  maxOutputBytes: Shape.optional(count), maxDigestLines: Shape.optional(count),
});
const lspServer = Shape.objectOf({
  serverCommand: Shape.isString, serverArgs: Shape.optional(strings), rootUri: Shape.optional(Shape.isString),
});
const identity = Shape.objectOf({
  privateKeyPkcs8Base64: Shape.optional(Shape.isString), agentRuntimeId: Shape.optional(Shape.isString),
});
const price = (value: unknown): value is number => Shape.isNumber(value) && value >= 0;
const prices = Shape.recordOf(Shape.objectOf({
  inputPer1M: price, outputPer1M: price, cachedInputPer1M: Shape.optional(price),
  cacheWriteInputPer1M: Shape.optional(price),
}));
const skill = Shape.objectOf({ name: Shape.isString, description: Shape.isString, instructions: Shape.isString });
const extraTools = (value: unknown): boolean => Array.isArray(value) && value.every(
  tool => Shape.isObject(tool) && Shape.isObject(tool.definition) && isCallable(tool.handler),
);

// SDK 允许端口实例。文件同形段复用原校验器，迁移字段只由切片解析。
const fields = {
  workspaceRoot: nonBlank,
  maxSteps: 'steps',
  turnTokenBudget: count,
  toolCallTimeoutMs: 'slice',
  model: port('generate'),
  fallbackModel: port('generate'),
  unconfiguredModel: isCallable,
  storage: port('load'),
  approvals: port('decide'),
  riskAcknowledgement: Shape.literal('unsafe-adapter-combination'),
  reasoning: Shape.literal(...REASONING_EFFORTS),
  sandbox: port('check'),
  events: port('emit'),
  tools: port('execute'),
  mcpServers: 'section',
  extraTools,
  compactionMaxTokens: count,
  compactionKeepRecent: count,
  compactionDeterministicShrink: Shape.isBoolean,
  nativeTokenAccounting: Shape.isBoolean,
  spill: port('spill'),
  spillAdapter: Shape.literal('memory', 'file'),
  spillDir: Shape.isString,
  spillMaxInlineBytes: 'slice',
  spillPreviewBytes: 'slice',
  spillMaxFiles: count,
  workers: port('register'),
  subagentMaxDepth: count,
  subagentConcurrency: positive,
  subagentMaxSteps: count,
  subagentTree: port('link'),
  fragments: strings,
  native: Shape.isBoolean,
  planMode: Shape.isBoolean,
  userResponder: port('ask'),
  todo: port('list'),
  plan: port('write'),
  deferredTools: strings,
  retrieval: port('search'),
  escalation: port('decide'),
  elevatedSandbox: port('check'),
  approvalCache: Shape.isBoolean,
  approvalCacheMaxEntries: positive,
  permission: 'section',
  approvalSuspend: Shape.isBoolean,
  modelRouter: 'section',
  providerPresets: 'section',
  modelRetry: 'slice',
  modelRetryMaxAttempts: 'slice',
  modelRetryBaseDelayMs: 'slice',
  modelCircuitBreaker: 'slice',
  modelCircuitBreakerThreshold: 'slice',
  modelCircuitBreakerOpenMs: 'slice',
  agentIdentity: identity,
  turnDiff: Shape.isBoolean,
  auditRecords: Shape.isBoolean,
  auditPrincipal: Shape.isString,
  ctaMode: mode,
  ctaStepUp: port('authorize'),
  effectJournal: Shape.isBoolean,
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
  longTermMemoryGovernance: Shape.isBoolean,
  longTermMemoryScope: Shape.isString,
  memoryConsolidate: Shape.isBoolean,
  memoryConsolidateMaxFacts: count,
  memoryIncludeToolOutput: Shape.isBoolean,
  longTermMemoryEncryption: Shape.isBoolean,
  longTermMemoryKeyFile: Shape.isString,
  costBudgetUsd: 'slice',
  toolCache: 'section',
  turnCostEnvelopeUsd: 'slice',
  routePricing: prices,
  costBudgetOnExceed: 'slice',
  costBudgetSoftRatio: 'slice',
  goalMaxIterations: positive,
  lspServer,
  live: port('onToolInput'),
  evolution: port('evaluate'),
  evolutionRlvr: 'section',
  promptInjectionGuard: value => Shape.isBoolean(value) || mode(value),
  capflow: 'section',
  retrievalContext: 'section',
  semanticRecall: 'section',
  contextPolicy: 'section',
  promptInjectionGuardWeakPolicy: Shape.literal('block', 'observe'),
  promptInjectionGuardThresholds: thresholds,
  selfVerify,
  decisionEngine: 'section',
  decisionEnginePort: port('decide'),
  authZenPolicy: Shape.isObject,
  skills: Shape.arrayOf(skill),
  allowWorkspaceSkills: Shape.isBoolean,
  media: 'section',
  plugin: 'section',
  capability: 'section',
  ssrfPolicy: 'section',
  limits: 'slice',
  interjection: 'section',
  calibratedAutonomy: 'section',
  rbac: 'section',
  runtimeTelemetry: port('record'),
} satisfies Record<keyof AttestConfig, ((value: unknown) => boolean) | 'section' | 'slice' | 'steps'>;

/** JavaScript 宿主输入只接受 AttestConfig 自身声明的可写字段。 */
export class AttestConfigInput {
  public resolve(input: AttestKernelInput, env: Readonly<NodeJS.ProcessEnv>) {
    const supplied = this.read(input.config);
    const hostSteps = input.maxSteps;
    if (hostSteps !== undefined) ConfigFieldGuard.validateLegacyNumbers({ maxSteps: hostSteps });
    const configPart = ConfigSnapshotComposer.copy({
      ...supplied,
      ...(input.providerPresets === undefined ? {} : { providerPresets: input.providerPresets }),
      ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
      ...(input.approvals === undefined ? {} : { approvals: input.approvals }),
      ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
      riskAcknowledgement: input.riskAcknowledgement ?? supplied.riskAcknowledgement,
    });
    const maxSteps = ConfigSnapshotComposer.maxSteps(hostSteps ?? configPart.maxSteps, env);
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
      if (check === 'steps') ConfigFieldGuard.validateLegacyNumbers({ maxSteps: values.maxSteps! });
    }
    ConfigValidation.validateSections(sections);
    this.validateEgress(values.ssrfPolicy?.networkEgress);
    return values;
  }

  private validateEgress(egress: NonNullable<AttestConfig['ssrfPolicy']>['networkEgress']): void {
    if (egress === undefined) return;
    if (!Shape.isObject(egress) || (egress.onEgress !== undefined && !isCallable(egress.onEgress)) ||
        (egress.lookup !== undefined && !isCallable(egress.lookup))) {
      throw new ConfigError('networkEgress 端口非法');
    }
    ConfigFieldGuard.validateEgress(egress, 'sdk');
  }
}
