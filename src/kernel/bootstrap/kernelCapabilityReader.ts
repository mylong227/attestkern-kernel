import type { AttestKernelCapabilities } from './attestKernelTypes/attestKernelCapabilities.ts';
import type { AttestKernelParts } from './attestKernelTypes/attestKernelParts.ts';
import { SemanticRecallConfigValidator } from '../config/semanticRecallConfigValidator.ts';
import { EnforcementModeResolver } from '../core/turn/enforcementModeResolver.ts';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { SandboxCapabilityTable } from '../adapters/sandbox/sandboxCapabilityTable.ts';
import { IsolationGuard } from '../security/install/sandboxes.ts';

/** 调用时读取运行状态，避免对工具、回执数量和安全设置保留过期快照。 */
export class KernelCapabilityReader {
  public constructor(private readonly kernel: Pick<AttestKernelParts,
    'workspaceRoot' | 'model' | 'modelCapabilities' | 'storage' | 'runtime' | 'config' | 'workbench' | 'mcp' | 'mcpServe' | 'receipts'
  >) {}

  public read(): AttestKernelCapabilities {
    const workbench = this.kernel.workbench;
    const mcp = this.kernel.mcp;
    const receipts = this.kernel.receipts;
    const sandbox = this.kernel.runtime.sandbox;
    const isolation = sandbox instanceof IsolationGuard ? sandbox.inspect() : undefined;
    return {
      workspaceRoot: this.kernel.workspaceRoot,
      model: this.kernel.model.name,
      ...(this.kernel.modelCapabilities === undefined ? {} : { modelCapabilities: this.kernel.modelCapabilities }),
      storage: this.kernel.storage.name,
      tools: this.kernel.runtime.tools.list().length,
      skills: this.kernel.config.skillRegistry.list().length,
      longTermMemory: this.kernel.runtime.longTermMemory !== undefined,
      planMode: this.kernel.config.planMode,
      approvals: this.kernel.runtime.approvals.name,
      sandbox: this.kernel.runtime.sandbox.name,
      readiness: {
        model: this.kernel.model.name === 'mock' ? 'mock' : 'configured-unprobed',
        storage: this.kernel.storage.name === 'memory' ? 'memory' : 'configured-unprobed',
        commands: !sandbox.wrapCommand ? 'no-wrapper'
          : isolation?.satisfied === false || this.kernel.runtime.approvals.name === 'deny'
            ? 'policy-denied' : 'requires-approval-check',
        verification: !this.kernel.config.selfVerify?.enabled ? 'disabled'
          : this.kernel.config.selfVerify.reporter ? 'reporter-configured' : 'no-independent-counts',
        ...(isolation ? { isolation } : {}),
      },
      egress: SandboxCapabilityTable.egress(this.kernel.config.ssrfPolicy?.networkEgress),
      networkIsolation: SandboxCapabilityTable.networkIsolation(this.kernel.config.ssrfPolicy?.networkEgress),
      workbench:
        workbench === undefined
          ? undefined
          : { host: workbench.host, port: workbench.port, url: workbench.url },
      mcp: mcp === undefined ? undefined : { tools: mcp.tools },
      mcpServe: this.kernel.mcpServe === undefined ? undefined : { url: this.kernel.mcpServe.url },
      receipts:
        receipts === undefined
          ? undefined
          : {
              issuerId: receipts.issuerId,
              signed: receipts.signed,
              anchored: receipts.anchored,
              persisted: receipts.persisted,
              certificates: receipts.certificates,
              count: receipts.chain.length(),
            },
      embedding: this.kernel.runtime.embedding !== undefined,
      semanticRecall: {
        requested: SemanticRecallConfigValidator.requested(this.kernel.config.semanticRecall),
        active: this.kernel.runtime.embedding !== undefined,
      },
      mediaStack: this.kernel.config.mediaStack !== undefined,
      pluginStack: this.kernel.config.pluginStack !== undefined,
      capabilityStack: this.kernel.config.capabilityStack !== undefined,
      evolution: this.kernel.runtime.evolution !== undefined,
      native: this.kernel.runtime.native !== undefined,
      telemetry: this.kernel.config.runtimeTelemetry !== undefined,
      securityPosture: {
        promptInjectionGuard: EnforcementModeResolver.modeOf(
          this.kernel.config.promptInjectionGuard,
        ),
        provenanceGuard: RuntimeFlags.resolve(this.kernel.runtime.flags).provenanceGuard,
        intentPolicy: this.kernel.runtime.intentPolicyMode ?? 'shadow',
        ctaMode: this.kernel.config.ctaMode ?? 'off',
        calibratedAutonomy: this.kernel.config.calibratedApproval !== undefined ? 'on' : 'off',
        approval: this.kernel.runtime.approvals.name,
        sandbox: this.kernel.runtime.sandbox.name,
        rbac: this.kernel.config.rbac?.enabled === true,
        selfVerify: this.kernel.config.selfVerify?.enabled === true,
        receiptsSigned: this.kernel.receipts?.signed === true,
        workbenchEnabled: this.kernel.workbench !== undefined,
        workbenchToken: (this.kernel.workbench?.token ?? '') !== '',
      },
    };
  }
}
