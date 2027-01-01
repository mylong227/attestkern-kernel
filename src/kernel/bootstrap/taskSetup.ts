import { ConfigError } from '../../contracts/errors/configError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { MOCK_ADAPTER_ID } from '../adapters/model/install/routing.ts';
import { DEFAULT_LONG_TERM_MEMORY_PATH } from '../config/memoryStackAssembler.ts';
import { runtimeTelemetryGuard } from '../config/runtimeTelemetryGuard.ts';
import { TaskProgress } from './attestKernelEventPorts/taskProgress.ts';
import type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
import type { AttestTaskOptions } from './attestKernelTypes/attestTaskOptions.ts';
import type { AttestTaskSettings } from './attestKernelTypes/attestTaskSettings.ts';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import { TaskApproval } from './taskApproval.ts';

const taskKeys = ['onApproval', 'onEvent', 'policy', 'features', 'integrations'] as const;
const optionKeys = ['workspaceRoot', 'maxSteps', 'storage', ...taskKeys] as const;
const nonBlank = Shape.matching(/\S/u);

/** 先限定宿主能表达的意图，再由 AttestConfigInput 和原配置切片验证实际字段。 */
export class TaskSetup {
  public readonly input: AttestKernelInput;
  public readonly storage: AttestTaskOptions['storage'];
  public readonly tenantId: string | undefined;
  public readonly requireAudit: boolean;

  public static matches(input: AttestKernelInput | AttestTaskSettings): input is AttestTaskSettings {
    if (!Shape.isObject(input)) return false;
    const storage: unknown = Object.getOwnPropertyDescriptor(input, 'storage')?.value;
    return (storage !== undefined && !Shape.isObject(storage)) || taskKeys.some(key => Object.hasOwn(input, key));
  }

  public constructor(request: string | AttestTaskSettings, options?: AttestTaskOptions) {
    if (typeof request !== 'string' && options !== undefined) throw new ConfigError('对象创建不能再传第二份选项');
    const values = typeof request !== 'string' ? request : options === undefined ? {} : options;
    // 旧危险组合的确认在普通入口撤销：不静默丢弃，明确指向受限执行。
    const declared: unknown = values;
    if (typeof declared === 'object' && declared !== null && Object.hasOwn(declared, 'riskAcknowledgement')) {
      throw new ConfigError('任务入口不接受 riskAcknowledgement；自动批准与无隔离的组合请改用受限执行：onApproval 明确授权，policy.minimumIsolation 声明底线');
    }
    this.keys(values, 'create', typeof request === 'string' ? optionKeys : ['model', ...optionKeys]);
    const model = typeof request === 'string' ? request : request.model;
    const { workspaceRoot, storage, maxSteps, onEvent, onApproval, integrations, features, policy } = values;
    if (workspaceRoot !== undefined && !nonBlank(workspaceRoot)) throw new ConfigError('workspaceRoot 必须是非空字符串');
    if (model !== undefined && typeof model !== 'string') throw new ConfigError('自定义模型请使用 integrations.model');
    if (storage !== undefined && storage !== 'memory' && storage !== 'jsonl' && storage !== 'sqlite') {
      throw new ConfigError('storage 仅允许 memory、jsonl、sqlite，自定义存储请使用 integrations.storage');
    }
    this.checkIntegrations(integrations);
    this.checkFeatures(features);
    this.checkTelemetry(features?.telemetry, integrations?.telemetry);
    this.checkMcp(features?.mcp, integrations?.mcpServers);
    if (policy !== undefined) {
      this.keys(policy, 'policy', ['maxSteps', 'turnTokenBudget', 'costBudgetUsd', 'minimumIsolation', 'approvalSuspend', 'requireAudit']);
      this.flag(policy.requireAudit, 'policy.requireAudit');
      // 老配置把非正值解释为停用预算。任务入口不能将显式上限转换成无限制。
      if (typeof policy.costBudgetUsd === 'number' && policy.costBudgetUsd <= 0) {
        throw new ConfigError('policy.costBudgetUsd 必须大于零');
      }
    }
    if (model !== undefined && integrations?.model !== undefined) throw new ConfigError('model 与 integrations.model 互斥');
    if (storage !== undefined && integrations?.storage !== undefined) throw new ConfigError('storage 与 integrations.storage 互斥');
    if (maxSteps !== undefined && policy?.maxSteps !== undefined) throw new ConfigError('maxSteps 与 policy.maxSteps 互斥');
    if (integrations?.tenantId !== undefined && workspaceRoot === undefined) throw new ConfigError('integrations.tenantId 要求显式 workspaceRoot');
    if (onApproval !== undefined && typeof onApproval !== 'function') throw new ConfigError('onApproval 必须是函数');
    if (onEvent !== undefined && typeof onEvent !== 'function') throw new ConfigError('onEvent 必须是函数');
    this.storage = storage;
    this.tenantId = integrations?.tenantId;
    this.requireAudit = policy?.requireAudit === true;
    const progress = onEvent && new TaskProgress(onEvent);
    this.input = {
      workspaceRoot, model: model?.trim() === MOCK_ADAPTER_ID ? undefined : model ?? integrations?.model,
      maxSteps: maxSteps === undefined ? policy?.maxSteps : maxSteps,
      storage: integrations?.storage,
      sandbox: integrations?.sandbox,
      telemetry: features?.telemetry === undefined ? integrations?.telemetry : features.telemetry,
      ...(features?.mcp === undefined || features.mcp === false ? {} : { mcp: typeof features.mcp === 'object' ? features.mcp : {} }),
      minimumIsolation: policy?.minimumIsolation, approvals: onApproval && new TaskApproval(onApproval),
      workbench: features?.workbench, mcpServe: features?.mcpServe,
      receipts: this.receipts(features?.receipts),
      config: {
        turnTokenBudget: policy?.turnTokenBudget, costBudgetUsd: policy?.costBudgetUsd,
        approvalSuspend: policy?.approvalSuspend, extraTools: integrations?.extraTools,
        authZenPolicy: integrations?.authZenPolicy, mcpServers: integrations?.mcpServers,
        providerPresets: integrations?.providerPresets,
        events: progress, live: progress, selfVerify: features?.selfVerify,
        longTermMemoryPath: features?.longTermMemory ? DEFAULT_LONG_TERM_MEMORY_PATH : undefined,
      },
    };
  }

  private checkIntegrations(value: AttestTaskOptions['integrations']): void {
    if (value === undefined) return;
    this.keys(value, 'integrations', ['storage', 'model', 'extraTools', 'providerPresets', 'tenantId', 'mcpServers', 'authZenPolicy', 'sandbox', 'telemetry']);
    const { storage, model, tenantId, authZenPolicy, sandbox, telemetry } = value;
    if (authZenPolicy !== undefined) {
      this.keys(authZenPolicy, 'integrations.authZenPolicy', ['decisionPort', 'expectedPolicyHash', 'organization']);
      if (typeof authZenPolicy.decisionPort?.evaluate !== 'function' || !nonBlank(authZenPolicy.expectedPolicyHash)) {
        throw new ConfigError('integrations.authZenPolicy 需要决策服务和预期策略摘要');
      }
    }
    if (tenantId !== undefined && !nonBlank(tenantId)) throw new ConfigError('integrations.tenantId 必须是非空字符串');
    if (storage !== undefined && (!nonBlank(storage?.name) || typeof storage.load !== 'function' || typeof storage.save !== 'function')) {
      throw new ConfigError('integrations.storage 需要名称、load 和 save');
    }
    if (model !== undefined && (!nonBlank(model?.name) || typeof model.generate !== 'function')) {
      throw new ConfigError('integrations.model 需要名称和 generate');
    }
    if (sandbox !== undefined && (!nonBlank(sandbox?.name) || typeof sandbox?.check !== 'function')) {
      throw new ConfigError('integrations.sandbox 需要名称和 check');
    }
    if (telemetry !== undefined && !runtimeTelemetryGuard.isPort(telemetry)) {
      throw new ConfigError('integrations.telemetry 需要提供 record、read、verify 的遥测端口');
    }
  }

  private checkFeatures(features: AttestTaskOptions['features']): void {
    if (features === undefined) return;
    this.keys(features, 'features', ['receipts', 'longTermMemory', 'selfVerify', 'workbench', 'mcpServe', 'telemetry', 'mcp']);
    for (const name of ['workbench', 'mcpServe', 'longTermMemory'] as const) this.flag(features[name], 'features.' + name);
    const receipts = features.receipts;
    if (receipts !== undefined && typeof receipts !== 'boolean') {
      this.keys(receipts, 'features.receipts', ['persist', 'certificates']);
      this.flag(receipts.persist, 'features.receipts.persist');
      this.flag(receipts.certificates, 'features.receipts.certificates');
    }
    if (features.telemetry !== undefined && typeof features.telemetry !== 'boolean') {
      this.keys(features.telemetry, 'features.telemetry', ['dir', 'path']);
      for (const value of [features.telemetry.dir, features.telemetry.path]) {
        if (value !== undefined && !nonBlank(value)) throw new ConfigError('features.telemetry 的 dir、path 必须是非空字符串');
      }
    }
    if (features.mcp !== undefined && typeof features.mcp !== 'boolean') {
      this.keys(features.mcp, 'features.mcp', ['timeoutMs', 'allowedServers']);
      const { timeoutMs, allowedServers } = features.mcp;
      if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)) {
        throw new ConfigError('features.mcp.timeoutMs 必须是正整数');
      }
      if (allowedServers !== undefined && (!Array.isArray(allowedServers) || allowedServers.some(name => !nonBlank(name)))) {
        throw new ConfigError('features.mcp.allowedServers 必须是非空名称数组');
      }
    }
  }

  /** 遥测只有一个来源：任务入口的落盘声明或宿主投递器，同时出现即冲突。 */
  private checkTelemetry(feature: NonNullable<AttestTaskOptions['features']>['telemetry'], port: RuntimeTelemetryPort | undefined): void {
    if (feature !== undefined && port !== undefined) throw new ConfigError('features.telemetry 与 integrations.telemetry 互斥');
  }

  /** 客户端显式启用：有服务器必有开关，有开关必有服务器，不留声明了却没接线的半状态。 */
  private checkMcp(
    feature: NonNullable<AttestTaskOptions['features']>['mcp'],
    servers: NonNullable<AttestTaskOptions['integrations']>['mcpServers'],
  ): void {
    const enabled = feature !== undefined && feature !== false;
    if (servers !== undefined && servers.length > 0 && !enabled) {
      throw new ConfigError('配置了 integrations.mcpServers 就必须启用 features.mcp');
    }
    if (enabled && (servers === undefined || servers.length === 0)) {
      throw new ConfigError('features.mcp 需要同时提供 integrations.mcpServers');
    }
  }

  private receipts(value: NonNullable<AttestTaskOptions['features']>['receipts']): AttestKernelInput['receipts'] {
    if (!this.requireAudit) return value;
    if (value === false || (typeof value === 'object' && (value.persist === false || value.certificates === false))) {
      throw new ConfigError('policy.requireAudit 与关闭回执、持久化或执行证书的 features.receipts 冲突');
    }
    return { persist: true, certificates: true };
  }

  private flag(value: boolean | undefined, field: string): void {
    if (value !== undefined && typeof value !== 'boolean') throw new ConfigError(field + ' 必须是布尔值');
  }

  private keys(value: object, field: string, names: readonly string[]): void {
    if (!Shape.isObject(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      throw new ConfigError(field + ' 必须是普通对象');
    }
    for (const key of Reflect.ownKeys(value)) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== 'string' || !names.includes(key) || !property?.enumerable || !('value' in property)) {
        throw new ConfigError(field + ' 含未知或非法选项 ' + String(key));
      }
    }
  }
}
