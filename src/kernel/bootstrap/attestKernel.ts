import { atomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { KernelSentinel } from './kernelSentinel.ts';
import { AttestAuditBundleWriter } from './attestAuditBundleWriter.ts';
import { AuditEvidenceComposer } from '../receipts/evidence/auditEvidenceComposer.ts';
import type { AuditBundleExportOptions } from './attestKernelTypes/auditBundleExportOptions.ts';
import type { AttestKernelCloseOptions } from './attestKernelTypes/attestKernelCloseOptions.ts';
import type { InterjectionDecision } from '../core/steering/interjectionClassifier.ts';
import type { ImageContent, FileAttachment } from '../../contracts/ports/model/model.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { SignedExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate/signedExecutionCertificate.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { ReceiptSigner } from '../receipts/receiptChain.ts';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { KernelHealthReport } from '../../contracts/ports/composition/kernelHealth/kernelHealthReport.ts';
import type { AttestKernelAuditBundle } from './attestKernelTypes/attestKernelAuditBundle.ts';
import type { AttestKernelAatBundle } from './attestKernelTypes/attestKernelAatBundle.ts';
import { KernelCapabilityReader } from './kernelCapabilityReader.ts';
import { DeliveryReport } from './deliveryReport.ts';
import { KernelShutdown } from './kernelShutdown.ts';
import type { RoutineSchedulerOptions } from '../../contracts/ports/schedule/routineSchedulerOptions.ts';
import type { RoutineHost } from '../../contracts/ports/schedule/routineHost.ts';
import type { VerificationHost } from '../../contracts/ports/runtime/completionGate/verificationHost.ts';
import { selfVerifyCommandDetector } from '../adapters/tool/verify/selfVerifyCommandDetector.ts';
import { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import { WorkspaceRevision } from '../adapters/workspace/workspaceRevision.ts';
import { VerificationPlanRunner } from '../composition/verificationPlanRunner.ts';
import type { AttestKernelCapabilities } from './attestKernelTypes/attestKernelCapabilities.ts';
import type { AttestKernelDisclosurePack } from './attestKernelTypes/attestKernelDisclosurePack.ts';
import type { AttestKernelDisclosureSelection } from './attestKernelTypes/attestKernelDisclosureSelection.ts';
import type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
import type { AttestKernelMcpHandle } from './attestKernelTypes/attestKernelMcpHandle.ts';
import type { AttestKernelMcpServeHandle } from './attestKernelTypes/attestKernelMcpServeHandle.ts';
import type { AttestKernelParts } from './attestKernelTypes/attestKernelParts.ts';
import type { AttestKernelReceiptsHandle } from './attestKernelTypes/attestKernelReceiptsHandle.ts';
import type { AttestKernelWorkbenchHandle } from './attestKernelTypes/attestKernelWorkbenchHandle.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { Agent } from '../composition/agent.ts';
import { ExecutionCertificates } from '../receipts/executionCertificate/executionCertificates.ts';
import { EventMerkle } from '../receipts/eventMerkle.ts';
import { AsyncFileLock } from '../util/concurrency/asyncFileLock.ts';
import { AatExporter } from '../receipts/aatExporter.ts';
import { ConformalAatVerifier } from '../receipts/conformalAatVerifier.ts';
import type { AatReliabilitySummary } from '../../contracts/ports/receipts/aat/aatReliabilitySummary.ts';
import type { ReliabilityReport } from '../eval/reliabilityReport.ts';
import { Jcs } from '../../foundation/jcs.ts';
import { API_VERSION } from '../../contracts/version.ts';
import type { AuditDeliveryOptions } from '../receipts/auditDelivery/auditDeliveryOptions.ts';
import { DisclosurePacks } from '../receipts/disclosurePack/disclosurePacks.ts';
import { attestKernelAssembler } from './attestKernelAssembler.ts';
import { AttestKernelSupport } from './attestKernelSupport.ts';
import { A2aHost } from '../composition/a2aHost.ts';
import { DefaultHostFacade } from '../composition/defaultHostFacade.ts';
import type { A2aServerOptions } from '../../contracts/ports/a2aServerOptions.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

export class AttestKernel {
  private readonly a2aHost: A2aHost;
  private readonly capabilityReader = new KernelCapabilityReader(this);
  private readonly auditWriter = new AttestAuditBundleWriter();

  /** 显式启动 A2A 1.0 HTTP 服务；绑定本内核 Agent 并纳入 close 生命周期。 */
  public serveA2a(options: Omit<A2aServerOptions, 'agent' | 'defaults' | 'hostFacade'> = {}): ReturnType<A2aHost['open']> {
    this.shutdown.assertOpen();
    return this.a2aHost.open(options);
  }
  /** 工作区根（工具 / 沙箱 / 存储的根）。 */
  public readonly workspaceRoot: string;
  /** 已解析配置（全部端口已装配）。 */
  public readonly config: ResolvedConfig;
  /** 运行时组合根（端口逃生口）。 */
  public readonly runtime: AttestRuntime;
  /** 主循环（本类代理了 runTask/resume/fork/cancel）。 */
  public readonly agent: Agent;
  /** 实际生效的模型端口。 */
  public readonly model: ModelPort;
  /** 实际生效的存储端口。 */
  public readonly storage: StoragePort;
  /** 工作台句柄（`workbench: false` 时 undefined）。 */
  public readonly workbench: AttestKernelWorkbenchHandle | undefined;
  /** MCP 客户端句柄（未配置 mcpServers 时 undefined）。 */
  public readonly mcp: AttestKernelMcpHandle | undefined;
  /** MCP 服务端发布句柄（未开启 mcpServe 时 undefined）。 */
  public readonly mcpServe: AttestKernelMcpServeHandle | undefined;
  /** 回执句柄（`receipts: false` 时 undefined）。 */
  public readonly receipts: AttestKernelReceiptsHandle | undefined;
  /** 执行证书目录（`receipts.certificates` 开启时；显式 `certificate()` 不受此限）。 */
  public readonly certificatesDir: string | undefined;
  /** 长期运行遥测端口（`telemetry` 未启用时 undefined）。 */
  public readonly telemetry: RuntimeTelemetryPort | undefined;
  /** 执行证书签名器（与回执共用；无签名器时不能签发证书）。 */
  private readonly certificateSigner: ReceiptSigner | undefined;

  /** 受控计划执行与未决尝试对账，调用者不能直接访问内部账本。 */
  public readonly verification: VerificationHost;
  private readonly activeChecks = new Map<string, AbortController>();
  private readonly shutdown: KernelShutdown;
  private issuingCertificates = 0;
  /** 内核哨兵（M55，惰性单例）：随内核构造一次，uptimeMs = 内核存活时长。 */
  private sentinel: KernelSentinel | undefined;

  public constructor(parts: AttestKernelParts) {
    this.workspaceRoot = parts.workspaceRoot;
    this.config = parts.config;
    this.runtime = parts.runtime;
    this.agent = parts.agent;
    this.a2aHost = new A2aHost(this.agent, this.runtime.host ?? new DefaultHostFacade());
    // parts.model 是启动时解析的原始适配器。宿主直调也必须经实际生效的路由和计费链。
    this.model = parts.config.model;
    this.storage = parts.storage;
    const options = this.config.selfVerify;
    this.shutdown = new KernelShutdown(parts, this.a2aHost, {
      checks: this.activeChecks, certificates: () => this.issuingCertificates,
    });
    this.rollback = (...args) => { this.shutdown.assertOpen(); return this.agent.rollback(...args); };
    this.previewFiles = (...args) => { this.shutdown.assertOpen(); return this.agent.previewFiles(...args); };
    this.restoreFiles = (...args) => { this.shutdown.assertOpen(); return this.agent.restoreFiles(...args); };
    this.sessionView = (...args) => { this.shutdown.assertOpen(); return this.agent.sessionView(...args); };
    this.forkPoints = (...args) => { this.shutdown.assertOpen(); return this.agent.forkPoints(...args); };
    this.forkAt = (...args) => { this.shutdown.assertOpen(); return this.agent.forkAt(...args); };
    this.activeTurnId = (...args) => { this.shutdown.assertOpen(); return this.agent.activeTurnId(...args); };
    this.steer = (...args) => { this.shutdown.assertOpen(); return this.agent.steer(...args); };
    this.verification = new VerificationPlanRunner(this.workspaceRoot, this.storage, {
      runtime: this.runtime,
      scope: this.config,
      checks: this.activeChecks, guardOpen: () => this.shutdown.assertOpen(),
      busy: id => this.agent.runningSessionIds().includes(id) || this.agent.reservedSessionIds().includes(id),
      revision: new WorkspaceRevision(options?.timeoutMs ?? SelfVerifyPolicy.DEFAULT_TIMEOUT_MS),
      runner: options?.enabled ? this.runtime.verificationRunner : undefined,
      policy: SelfVerifyPolicy.from({
        ...(options?.maxRunsPerSession !== undefined && { maxRunsPerSession: options.maxRunsPerSession }),
        ...(options?.cooldownMs !== undefined && { cooldownMs: options.cooldownMs }),
        ...(options?.maxOutputBytes !== undefined && { maxOutputBytes: options.maxOutputBytes }),
        ...(options?.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
      }), configuredCommand: options?.command,
    });
    this.workbench = parts.workbench;
    this.mcp = parts.mcp;
    this.mcpServe = parts.mcpServe;
    this.receipts = parts.receipts;
    this.certificatesDir = parts.certificatesDir;
    this.certificateSigner = parts.certificateSigner;
    this.telemetry = parts.telemetry;
  }

  /** 对已返回的结果给出机读交付原因。不会重做工具或重新读取工作区。 */
  public readonly deliveryReport = DeliveryReport.of;

  /** 仅向宿主建议检查范围及命令，不申请权限、不派发，不写入事件或模型上下文。 */
  public planVerification(paths: readonly string[]) {
    this.shutdown.assertOpen();
    return selfVerifyCommandDetector.boundPlan(this.workspaceRoot, paths, this.config.selfVerify?.command);
  }

  /** 显式装入一个宿主驱动的调度器。打开不轮询，不隐式执行任务。close 负责停止领取和取消。 */
  public async openRoutines(storePath: string, options: RoutineSchedulerOptions = {}): Promise<RoutineHost> {
    this.shutdown.assertOpen();
    if (!storePath?.trim()) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '需要定时任务存储路径');
    const { RoutineScheduler: Scheduler } = await import('../automation/routineScheduler.ts');
    const scheduler = new Scheduler(storePath, options);
    this.shutdown.attachRoutines(scheduler);
    return {
      add: routine => { this.shutdown.assertOpen(); scheduler.add(routine); },
      remove: (name, scope) => { this.shutdown.assertOpen(); return scheduler.remove(name, scope); },
      list: () => { this.shutdown.assertOpen(); return scheduler.list(); },
      reconcile: (name, outcome, scope) => {
        this.shutdown.assertOpen();
        return scheduler.reconcile(name, outcome, scope);
      },
      start: (run, tickMs, scope) => { this.shutdown.assertOpen(); scheduler.start(run, tickMs, scope); },
      tick: async (run, scope) => { this.shutdown.assertOpen(); await scheduler.tick(run, scope); },
      stop: () => scheduler.stop(),
    };
  }

  /** 只读查看检查点的覆盖范围与待核对文件。 */
  public previewRollback(sessionId: string, label?: string) {
    this.shutdown.assertOpen();
    return this.agent.previewRollback(sessionId, label);
  }

  /** 按一次确认和当前策略回退检查点覆盖的历史与文件。 */
  public readonly rollback: Agent['rollback'];
  /** 只预览所选文件，不回卷会话。 */
  public readonly previewFiles: Agent['previewFiles'];
  /** 保留历史，仅恢复已确认的文件。 */
  public readonly restoreFiles: Agent['restoreFiles'];
  /** 当前连接可见的会话快照，recovery 标明是否完成了中断的恢复。 */
  public readonly sessionView: Agent['sessionView'];
  /** 已提交的完整回合位置。 */
  public readonly forkPoints: Agent['forkPoints'];
  /** 只创建历史分支，后续执行须单独调用 resume。 */
  public readonly forkAt: Agent['forkAt'];
  /** 返回当前可插话的回合 ID。 */
  public readonly activeTurnId: Agent['activeTurnId'];
  /** 排队并返回独立的步骤边界收据。 */
  public readonly steer: Agent['steer'];

  /** 执行一次新任务（委托 `Agent.runTask`；开启证书时自动签发）。 */
  public async runTask(
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    sessionId?: string,
  ): Promise<AgentResult> {
    this.shutdown.assertOpen();
    if (sessionId && this.activeChecks.has(sessionId)) throw new AttestError(ErrorCode.SESSION_BUSY, '会话正在验证');
    return this.issueCertificate(await this.agent.runTask(prompt, images, files, sessionId));
  }

  /** 续跑既有会话（委托 `Agent.resume`；开启证书时自动签发）。 */
  public async resume(
    sessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    this.shutdown.assertOpen();
    if (this.activeChecks.has(sessionId)) throw new AttestError(ErrorCode.SESSION_BUSY, '会话正在验证');
    return this.issueCertificate(await this.agent.resume(sessionId, prompt, images, files));
  }

  /**
   * 恢复挂起回合（R1 一等 interrupt/resume）：按命令注入结论并继续同一回合。
   *
   * 宿主从 `runTask`/`resume` 结果读到 `interrupted:true + pendingRequests` 后，
   * 持久化该结果（跨进程恢复要求持久 StoragePort），任意时刻调本方法注入裁决：
   * approve 放行 / deny 拒绝 / override 以新参数重试。伪造或残缺命令 fail-closed。
   * @param sessionId 挂起会话 id。
   * @param commands 恢复命令列表。
   * @returns 续跑后的会话结果（再次挂起时结果同样带 pendingRequests）。
   */
  public async resumeSuspended(
    sessionId: string,
    commands: readonly ResumeCommand[],
  ): Promise<AgentResult> {
    this.shutdown.assertOpen();
    if (this.activeChecks.has(sessionId)) throw new AttestError(ErrorCode.SESSION_BUSY, '会话正在验证');
    return this.issueCertificate(await this.agent.resumeSuspended(sessionId, commands));
  }

  /** 分叉会话（委托 `Agent.fork`；开启证书时自动签发）。 */
  public async fork(
    sourceSessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    this.shutdown.assertOpen();
    return this.issueCertificate(await this.agent.fork(sourceSessionId, prompt, images, files));
  }

  /** 取消在跑回合（缺省全部会话）。 */
  public cancel(reason: 'user' | 'timeout' | 'shutdown' = 'user', sessionId?: string): void {
    for (const [id, controller] of this.activeChecks) {
      if (sessionId === undefined || sessionId === id) controller.abort();
    }
    this.agent.cancelCurrentRun(reason, sessionId);
  }

  /**
   * 插话相关性判定（M117）：一条新消息与某会话当前话题是否相关（词表来自
   * `attestkern.json` 的 interjection 段——出厂词表逐键覆盖）。宿主拿判定结果
   * 自决「并入当前任务 vs 新任务」：相关消息可经 `kernel.agent.steering.enqueue`
   * 在步边界注入当前回合。
   * @param sessionId 会话 id（取该会话事件流作话题上下文）。
   * @param text 新消息文本。
   * @returns 判定结果（related / reason / score）；会话无事件时 undefined。
   */
  public classifyInterjection(sessionId: string, text: string): Promise<InterjectionDecision | undefined> {
    return this.agent.classifyInterjection(sessionId, text);
  }

  /**
   * 为某个会话签发**运行级执行证书**（事件 Merkle 根 + 回执链尾绑定 + 工具面摘要）。
   *
   * 与回执链的分工：回执证明「每个动作被签发」，证书证明「这整段事件流完整、顺序未被换、
   * 且与回执链尾是同一次运行」。收证方拿事件流 + 证书 + `trustStore()` 离线复核。
   * @param sessionId 会话 id（必须已有事件）。
   * @returns 已签名证书（可直接 JSON 序列化交给复核方）。
   * @throws Error 未启用回执签名器 / 会话无事件。
   */
  public async certificate(sessionId: string): Promise<SignedExecutionCertificate> {
    const signer = this.certificateSigner;
    if (signer === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 
        `AttestKernel: 执行证书需要回执签名器（receipts 开启且未设 sign:false）——` +
          `未签名证书无法证明来源，故不产出`,
      );
    }
    const events = await this.agent.eventsOf(sessionId);
    if (events.length === 0) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `AttestKernel: 会话 ${String(sessionId)} 没有事件，无法签发执行证书`);
    }
    // 2026-11-07 审计 P1-17：导出前先把回执队列落链——否则证书的链尾绑定与导出瞬间
    // 的实际链尾可能不同（队列里的在途回执尚未入链），离线复核会假红。
    await this.receipts?.flush();
    return await this.signCertificateOf(events, sessionId);
  }

  /**
   * 用**调用方已取得的事件快照**签发证书（不在内部重读事件流）。
   *
   * 导出路径必须复用同一次快照：先读 events 再调 `certificate(sessionId)` 会二次读取，
   * 在跑会话两次长度不同 ⇒ 包内事件与证书 eventCount/eventRoot 不匹配（自产包被自己判红）。
   * @param events 事件快照。
   * @param sessionId 会话 id。
   * @returns 已签名证书。
   */
  private async signCertificateOf(
    events: readonly SessionEvent[],
    sessionId: string,
    issuedAt?: string,
  ): Promise<SignedExecutionCertificate> {
    return await AttestKernelSupport.signCertificate(
      events,
      sessionId,
      this.certificateSigner,
      this.receipts,
      this.runtime.tools.list(),
      issuedAt,
    );
  }

  /**
   * 导出**单文件审计包**（M16）：事件流 + 执行证书 + 回执链 + 整包签名，一次交付。
   *
   * 与 `receipts.exportBundle()` 的分工：后者只交付回执链三件套（轻、适合动作级复核）；
   * 本方法交付「事件完整性 + 回执 + 证书」的完整运行证明（大，适合归档取证）。
   * @param sessionIds 要打包的会话 id（至少一个；每个会话必须有事件）。
   * @param directory 目标目录（缺省 `<workspace>/.attestkern/audit-bundles/<issuer>-<时间>.bundle`）。
   * @param delivery 交付编码选项（M20，可选）：提供即写「manifest + 分片」而非裸
   *   bundle.json——gzip 压缩 / 口令加密（scrypt+AES-256-GCM）/ 分片；复核仍用同一条
   *   CLI（`verifyBundle.mjs manifest.json trust.json --passphrase=…`，零出网）。
   * @param reliability 可靠性报告（可选；摘要写入包级 `reliability`）。
   * @param options 可选导出选项：`timeline` 生成 HTML 时间线，`evidence` 封装外部签名证据信封。
   * @returns 生成的文件路径 + 已签名包 + 摘要（交付模式下 bundlePath 省略、manifestPath/partPaths 出现）。
   * @throws Error 未启用签名器 / 无会话 / 会话无事件 / 落盘失败。
   */
  public async exportAuditBundle(
    sessionIds: readonly string[],
    directory?: string,
    delivery?: AuditDeliveryOptions,
    reliability?: ReliabilityReport,
    options?: AuditBundleExportOptions,
  ): Promise<AttestKernelAuditBundle> {
    const signer = this.certificateSigner;
    const receipts = this.receipts;
    if (signer === undefined || receipts === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 
        `AttestKernel: 审计包需要回执签名器（receipts 开启且未设 sign:false）`,
      );
    }
    if (sessionIds.length === 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `AttestKernel: exportAuditBundle 需要至少一个 sessionId`);
    }
    // 2026-11-07 审计 P1-17：导出前 flush 在途回执（链尾与 receipts 必须取自同一时刻）。
    await receipts.flush();
    const allReceipts = receipts.chain.export();
    // 证书时间也是主体摘要的一部分。复签必须能重建原始快照。
    const exportedAt = options?.evidence ? AuditEvidenceComposer.exportedAtOf(options.evidence) : new Date().toISOString();
    const runs = [];
    for (const sessionId of sessionIds) {
      const events = await this.agent.eventsOf(sessionId);
      if (events.length === 0) {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, `AttestKernel: 会话 ${String(sessionId)} 没有事件，无法打包`);
      }
      // 证书绑定的是**全局链当前尾**（issuer 单链跨会话共享）；不要按会话过滤回执——
      // 过滤会破坏 previousReceiptHash 连续性，也会让「链尾前缀」对不上。
      // 用上面同一次 events 快照签发：二次 eventsOf 会让在跑会话的包与证书长度不一致。
      const signedCertificate = await this.signCertificateOf(events, sessionId, exportedAt);
      runs.push({ events, certificate: signedCertificate.certificate });
    }
    return this.auditWriter.write({
      exportedAt,
      runs,
      receipts: allReceipts,
      reliability: await this.reliabilitySummary(reliability),
      signer,
      workspaceRoot: this.workspaceRoot,
      issuerId: receipts.issuerId,
      trustStore: () => receipts.trustStore(),
      directory,
      delivery,
      options,
    });
  }

  /** 审计包与 AAT 共用同一份摘要规则，未附报告时不加载评测实现。 */
  private async reliabilitySummary(report?: ReliabilityReport): Promise<AatReliabilitySummary | undefined> {
    if (report === undefined) return undefined;
    const { ReliabilityReports } = await import('../eval/reliabilityReport/reliabilityReports.ts');
    return ReliabilityReports.summaryForAat(report);
  }

  /**
   * 导出单会话 **AAT 决策级审计证据**（IETF Agent Audit Trail 的可实现子集）。
   *
   * 与 `exportAuditBundle()` 的分工：后者是回执 + 证书 + 事件的归档取证包；
   * 本方法输出「执行前决策 / 审批 / 委派 / 生命周期」的 AAT 记录链与 session_hash，
   * 收证方可直接按 AAT 字段复核（`AatExporter.verify` 同一实现）。
   *
   * @param sessionId 会话 id（必须有事件）。
   * @param directory 目标目录（缺省 `<workspace>/.attestkern/aat/<sessionId>`）。
   * @param reliability 可靠性报告（可选；摘要作为 lifecycle 记录进入 AAT）。
   * @returns 文件路径、AAT 记录、摘要与复核结论。
   * @throws Error 会话无事件 / AAT 复核失败 / 落盘失败（fail-closed，不导出坏证据）。
   */
  public async exportAat(
    sessionId: string,
    directory?: string,
    reliability?: ReliabilityReport,
  ): Promise<AttestKernelAatBundle> {
    const events = await this.agent.eventsOf(sessionId);
    if (events.length === 0) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `AttestKernel: 会话 ${String(sessionId)} 没有事件，无法导出 AAT`);
    }
    const principal = this.config.auditPrincipal;
    const agentId = this.config.identity?.runtimeId() ?? 'urn:agent:attestkern';
    const summary = await this.reliabilitySummary(reliability);
    const built = AatExporter.build(events, {
      agentId,
      agentVersion: API_VERSION,
      trustLevel: this.config.identity === undefined ? 'L0' : 'L1',
      ...(principal !== undefined ? { principal } : {}),
      ...(summary !== undefined ? { reliability: summary } : {}),
    });
    const verdict = AatExporter.verify(built.records, {
      requirePrincipal: principal !== undefined,
    });
    const conformal = ConformalAatVerifier.verify(built.records);
    if (!verdict.ok || !conformal.ok) {
      const codes = [...verdict.problems, ...conformal.problems].map((problem) => problem.code);
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `AttestKernel: AAT 复核失败（${codes.join(',')}），拒绝导出坏证据`,
      );
    }
    const target =
      directory === undefined
        ? join(
            this.workspaceRoot,
            '.attestkern',
            'aat',
            AttestKernelSupport.safeFilePart(sessionId),
          )
        : resolve(directory);
    await mkdir(target, { recursive: true });
    const aatPath = join(target, 'aat.json');
    const digestPath = join(target, 'digest.txt');
    const body = {
      schemaVersion: 1,
      sessionId,
      records: built.records,
      sessionHash: built.sessionHash,
    };
    await writeFile(aatPath, `${JSON.stringify(body, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    const digest = createHash('sha256').update(Jcs.serialize(body), 'utf8').digest('hex');
    await writeFile(digestPath, `${digest}\n`, { encoding: 'utf8', mode: 0o600 });
    return {
      directory: target,
      aatPath,
      digestPath,
      digest,
      records: built.records,
      sessionHash: built.sessionHash,
      verdict,
    };
  }

  /**
   * 导出**选择性披露包**（M18）：只交子集事件仍可离线复核的最小披露交付物。
   *
   * 与 `exportAuditBundle()` 的分工：后者交付全量事件流（归档取证）；本方法只为
   * 选中事件附包含证明（M14），未选事件不出包；回执链裁剪到证书绑定的必需前缀。
   * 仅当回执链前缀均属于所选会话时，证书绑定该前缀。
   * @param selections 每会话的披露选择（indices 为事件下标，0 起）。
   * @param directory 目标目录（缺省 `<workspace>/.attestkern/audit-bundles/<issuer>-<时间>.disclosure`）。
   * @returns 生成的文件路径 + 已签名包 + 摘要。
   * @throws Error 未启用签名器 / 无选择 / 会话无事件 / 披露下标越界或重复。
   */
  public async exportDisclosurePack(
    selections: readonly AttestKernelDisclosureSelection[],
    directory?: string,
  ): Promise<AttestKernelDisclosurePack> {
    const signer = this.certificateSigner;
    const receipts = this.receipts;
    if (signer === undefined || receipts === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 
        `AttestKernel: 披露包需要回执签名器（receipts 开启且未设 sign:false）`,
      );
    }
    if (selections.length === 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `AttestKernel: exportDisclosurePack 需要至少一个会话的披露选择`);
    }
    await receipts.flush();
    const selectedIds = new Set(selections.map((selection) => selection.sessionId));
    const chain = receipts.chain.export();
    const allowedChain = chain.every((entry) => selectedIds.has(entry.payload.sessionId)) ? chain : undefined;
    const receipt = allowedChain === undefined || allowedChain.length === 0 ? undefined : {
      issuerId: receipts.issuerId,
      receiptCount: allowedChain.length,
      tailHash: receipts.chain.tailHash(),
    };
    const runs = [];
    for (const selection of selections) {
      const events = await this.agent.eventsOf(selection.sessionId);
      if (events.length === 0) {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, 
          `AttestKernel: 会话 ${String(selection.sessionId)} 没有事件，无法披露`,
        );
      }
      const certificate = ExecutionCertificates.build({
        events, sessionId: selection.sessionId, tools: this.runtime.tools.list(),
        ...(receipt === undefined ? {} : { receipt }),
      });
      runs.push({
        events,
        indices: selection.indices,
        certificate,
      });
    }
    const pack = DisclosurePacks.build({
      runs,
      receipts: allowedChain,
      exportedAt: new Date().toISOString(),
    });
    const signed = await DisclosurePacks.sign(pack, signer);
    const stamp = AttestKernelSupport.stamp();
    const target =
      directory === undefined
        ? join(
            this.workspaceRoot,
            '.attestkern',
            'audit-bundles',
            `${AttestKernelSupport.safeFilePart(receipts.issuerId)}-${stamp}.disclosure`,
          )
        : resolve(directory);
    await mkdir(target, { recursive: true });
    const packPath = join(target, 'disclosure.json');
    const trustPath = join(target, 'trust.json');
    const digestPath = join(target, 'digest.txt');
    const digest = DisclosurePacks.digest(pack);
    await writeFile(packPath, `${JSON.stringify(signed, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(trustPath, `${JSON.stringify(receipts.trustStore(), null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(digestPath, `${digest}\n`, { encoding: 'utf8', mode: 0o600 });
    return { directory: target, packPath, trustPath, digestPath, digest, signed };
  }

  /** 只签已提交的这轮历史，锁内读取附件外置后的实际版本。 */
  private async issueCertificate(result: AgentResult): Promise<AgentResult> {
    const dir = this.certificatesDir;
    if (!dir) return result;
    if (result.persisted !== true) {
      this.shutdown.noteCertificate(false);
      return result;
    }
    const { sessionId, events } = result;
    const path = join(dir, AttestKernelSupport.certificateName(sessionId));
    let verified = false;
    const issue = async (): Promise<void> => {
      const expected = this.storage.persistedView ? await this.storage.persistedView(sessionId, events) : events;
      const committedRoot = EventMerkle.build(expected).root;
      const stored = await this.storage.load(sessionId);
      if (!stored.length || stored.length !== events.length || EventMerkle.build(stored).root !== committedRoot) {
        throw new AttestError(ErrorCode.CONFLICT, '会话提交版本已变化，未签发证书');
      }
      await this.receipts?.flush();
      const receipt = this.receipts?.chain.summary();
      const signed = await this.signCertificateOf(stored, sessionId);
      const trustStore = this.receipts?.trustStore();
      if (receipt && trustStore && Object.hasOwn(trustStore, signed.signature.kid)) {
        const verdict = ExecutionCertificates.verify(stored, signed, { trustStore, receipt });
        if (!verdict.ok || !verdict.signatureChecked) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, '自动签证核验未通过');
        }
        verified = true;
      }
      const previous = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (previous !== undefined && JSON.parse(previous)?.certificate?.sessionId !== sessionId) {
        throw new AttestError(ErrorCode.CONFLICT, '旧证书属于其他会话，请先归档');
      }
      await atomicFileWriter.write(path, JSON.stringify(signed, null, 2) + '\n', { mode: 0o600, durable: true });
    };
    this.issuingCertificates++;
    try {
      if (this.storage.withSessionLock) await this.storage.withSessionLock(sessionId, issue);
      else await AsyncFileLock.run(path, issue);
      this.shutdown.noteCertificate(verified);
      return verified ? { ...result, certificateIssued: true } : result;
    } catch (error) {
      this.shutdown.noteCertificate(false);
      return { ...result, certificateError: AttestKernelSupport.messageOf(error) };
    } finally {
      this.issuingCertificates--;
    }
  }

  /** 当前能力清单（每次调用重新取数，不缓存过期状态）。 */
  public capabilities(): AttestKernelCapabilities {
    return this.capabilityReader.read();
  }

  /**
   * 内核哨兵（M55）：一次调用产出六分区机读健康报告（fail-soft——探测失败 degraded + 问题码，
   * 绝不静默也不崩诊断本身）。嵌入者可直接打日志或喂给监控。
   * @returns 机读健康报告（含人读 summary）。
   */
  public diagnostics(): KernelHealthReport {
    // 哨兵实例随内核构造一次（uptimeMs = 内核存活时长，而非本次调用瞬间——二轮自查）；
    // 余额以账本为准，包含在途及待核对金额。仅有降级信号的外部运行时仍按原方式估算。
    const runtime = this.runtime;
    const billing = this.config.budgetDegrade?.billing;
    this.sentinel ??= new KernelSentinel({
      kernel: this,
      ...(runtime.budgetDegrade !== undefined
        ? {
            budgetSnapshot: {
              limitUsd: runtime.budgetDegrade.limitUsd,
              get spentUsd(): number | undefined {
                return runtime.budgetDegrade?.spentUsd;
              },
              get remainingUsd(): number | undefined {
                if (billing) return billing.snapshot().remainingUsd;
                const spent = runtime.budgetDegrade?.spentUsd;
                const limit = runtime.budgetDegrade?.limitUsd;
                return spent === undefined || limit === undefined ? undefined : limit - spent;
              },
              get exceeded(): boolean {
                const spent = runtime.budgetDegrade?.spentUsd;
                const limit = runtime.budgetDegrade?.limitUsd;
                return spent !== undefined && limit !== undefined && spent >= limit;
              },
            },
          }
        : {}),
      // M64 prompt cache 读数桥：runtime 台账的 latest()（Agent 回合收尾写入；无观测时 undefined）。
      ...(runtime.contextCacheReadout !== undefined
        ? { cacheReadout: () => runtime.contextCacheReadout?.latest() }
        : {}),
      // M94 工具结果预算读数桥：runtime 台账的 latest()（Agent 回合收尾写入；无观测时 undefined）。
      ...(runtime.toolResultBudgetReadout !== undefined
        ? { budgetReadout: () => runtime.toolResultBudgetReadout?.latest() }
        : {}),
    });
    return this.sentinel.report();
  }

  /** 分出口报告关闭结果。强制审计还需核对本轮签证。 */
  public shutdownReport() {
    return this.shutdown.shutdownReport();
  }

  /** 首次调用确定策略，重复调用共享同一关闭结果。 */
  public close(options: AttestKernelCloseOptions = {}): Promise<void> {
    return this.shutdown.close(options);
  }
  /**
   * 一次调用装配内核的全部宿主侧能力。
   * @param input 见 {@link AttestKernelInput}。
   * @returns 已就绪的内核句柄。
   */
  public static create(input: AttestKernelInput = {}): Promise<AttestKernel> {
    return attestKernelAssembler.assemble(input, (parts) => new AttestKernel(parts));
  }
}

// 稳定导入路径（原 `createAttestKernel.ts` barrel 已收编进本文件——M119 文档账实清偿：
// 旧入口名 `createAttestKernel` 全链退役，句柄类与全部选项/句柄类型由本模块一并再导出）：
export type { AttestKernelAuditBundle } from './attestKernelTypes/attestKernelAuditBundle.ts';
export type { AttestKernelAatBundle } from './attestKernelTypes/attestKernelAatBundle.ts';
export type { AttestKernelCapabilities } from './attestKernelTypes/attestKernelCapabilities.ts';
export type { AttestKernelDisclosurePack } from './attestKernelTypes/attestKernelDisclosurePack.ts';
export type { AttestKernelDisclosureSelection } from './attestKernelTypes/attestKernelDisclosureSelection.ts';
export type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
export type { AttestKernelMcpHandle } from './attestKernelTypes/attestKernelMcpHandle.ts';
export type { AttestKernelMcpOptions } from './attestKernelTypes/attestKernelMcpOptions.ts';
export type { AttestKernelMcpServeHandle } from './attestKernelTypes/attestKernelMcpServeHandle.ts';
export type { AttestKernelMcpServeOptions } from './attestKernelTypes/attestKernelMcpServeOptions.ts';
export type { AttestKernelReceiptBundle } from './attestKernelTypes/attestKernelReceiptBundle.ts';
export type { AttestKernelReceiptOptions } from './attestKernelTypes/attestKernelReceiptOptions.ts';
export type { AttestKernelReceiptsHandle } from './attestKernelTypes/attestKernelReceiptsHandle.ts';
export type { AttestKernelTelemetryOptions } from './attestKernelTypes/attestKernelTelemetryOptions.ts';
export type { AttestKernelWorkbenchHandle } from './attestKernelTypes/attestKernelWorkbenchHandle.ts';
export type { AttestKernelWorkbenchOptions } from './attestKernelTypes/attestKernelWorkbenchOptions.ts';
export type { ReceiptPersistOptions } from './receiptPersistence/receiptPersistOptions.ts';
