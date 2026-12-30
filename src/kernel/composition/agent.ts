import type { FileAttachment, ImageContent } from '../../contracts/ports/model/model.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { SkillRegistryPort } from '../../contracts/ports/skill/skillRegistryPort.ts';
import { WorkspaceIdentity } from './workspaceIdentity.ts';
import { WorkspaceRevision } from '../adapters/workspace/workspaceRevision.ts';
import { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import { VerificationBudget } from '../adapters/tool/verify/verificationBudget.ts';
import { TestEvidenceVerdict } from '../adapters/tool/verify/testEvidenceVerdict.ts';
import { CheckpointManager } from '../adapters/storage/checkpointManager.ts';
import { EffectJournal } from '../adapters/storage/effectJournal.ts';
import { LongHorizonCoordinator } from '../autonomy/longHorizonCoordinator.ts';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { SessionInjector } from '../context/sessionInjector.ts';
import type { SteeringQueue } from '../core/steering/steeringQueue.ts';
import type { InterjectionDecision } from '../core/steering/interjectionClassifier.ts';
import { Agent as AgentLoop } from '../core/agent.ts';
import { AgentStepAssembler } from './agentStepAssembler.ts';
import { hostLogger } from '../util/logger.ts';
import { hostIds } from '../util/id.ts';

export type { AgentResult };

/** 公开 Agent 构造入口。核心循环只接收本实例的服务与回合装配函数。 */
export class Agent implements AgentPort {
  public readonly steering: SteeringQueue;
  private readonly loop: AgentLoop;
  private readonly checkpoints: CheckpointManager;

  public constructor(runtime: AttestRuntime, skills?: SkillRegistryPort) {
    const environment = runtime.envSnapshot ?? Object.freeze({ ...(runtime.host?.env.current() ?? {}) });
    const flags = RuntimeFlags.resolve(runtime.flags);
    const sections = ConfigSections.view(runtime.config);
    // 缺省复用启动时装配的 ResolvedConfig.skillRegistry，保持工作区技能授权范围一致。
    // 为什么必须在这里兜底，而不是要求每个调用点显式传：实测 11 个 `new Agent(runtime)` 调用点里
    // **只有 1 个**（server 的 agentRuntimeHost）传了技能注册表 ⇒ 配置文件/CLI 受种的技能在
    // CLI、子代理、工作流、eval 等全部路径上**从不注入**（声明支持、全链路静默失效）。
    // 默认取运行时这份之后，任何新增调用点都不会再漏，也不需要各自记住这件事。
    const injector = new SessionInjector({
      skills: skills ?? sections.platform.skillRegistry,
      longTermMemory: runtime.longTermMemory,
      ...(sections.memory.longTermMemoryScope !== undefined
        ? { memoryScopeId: sections.memory.longTermMemoryScope }
        : {}),
      trustedOnly: flags.trustedMemoryOnly,
      flags,
      // R7 技能预授权（SEP-2640 `allowed-tools`）：运行时组合根持有的台账，
      // 每回合注入后登记受信技能的预授权；未接线时零行为变更。
      ...(runtime.skillPreapproval !== undefined
        ? { skillPreapproval: runtime.skillPreapproval }
        : {}),
    });
    const autoCheckpoints = new CheckpointManager(runtime.storage, {
      workspaceRoot: sections.workspace.workspaceRoot,
      // 2026-12-12 CR3：自动恢复（`resume` 里的 `autoCheckpoints.recover`）必须能重放**文件**侧
      // 回滚。检查点回滚日志可能是带 `GitWorkspaceSnapshot` 的 checkpoint 工具写下的
      // （beforeFiles/afterFiles 非空）；这里不注入快照端口时，`restore` 必抛 NOT_CONFIGURED，
      // 日志永不删除 ⇒ 该会话此后每次 resume 都在开场失败（只能手工删日志）。
      ...(runtime.workspaceSnapshot !== undefined ? { snapshotter: runtime.workspaceSnapshot } : {}),
    });
    this.checkpoints = autoCheckpoints;
    const taskRevision = new WorkspaceRevision();
    const longHorizon = new LongHorizonCoordinator({
      withBudget: new VerificationBudget(Date.now, runtime.storage).additional(sections.workspace.workspaceRoot, {
        cooldownMs: sections.tools.selfVerify?.cooldownMs ?? SelfVerifyPolicy.DEFAULT_COOLDOWN_MS,
        maxRunsPerSession: sections.tools.selfVerify?.maxRunsPerSession ?? SelfVerifyPolicy.DEFAULT_MAX_RUNS_PER_SESSION,
      }),
      observeRevision: signal => taskRevision.observe(sections.workspace.workspaceRoot, signal),
      evidence: {
        commandId: command => TestEvidenceVerdict.commandId(command),
        assess: (outcome, before, after) => {
          const verdict = TestEvidenceVerdict.of(outcome.command, outcome.output);
          return {
            verification: verdict.summarize(outcome, { source: 'turn-end', before, after, narrowed: false }),
            blocker: verdict.blocker(),
          };
        },
      },
      workspaceRoot: sections.workspace.workspaceRoot,
      verificationRunner: runtime.verificationRunner,
      // 阶段4-d-5：生效环境取注入快照（envSnapshot / 宿主端口），core 不再自行读进程 env。
      env: environment,
    });
    const root = sections.workspace.workspaceRoot;
    this.loop = new AgentLoop(runtime, {
      log: runtime.host?.log ?? hostLogger,
      ids: runtime.host?.ids ?? hostIds,
      environment,
      workspace: WorkspaceIdentity.normalize(root),
      injector,
      checkpoints: autoCheckpoints,
      longHorizon,
      openEffects: (sessionId) => new EffectJournal(EffectJournal.pathFor(root, sessionId)).load(),
      assemble: AgentStepAssembler.assemble,
    });
    this.steering = this.loop.steering;
  }

  /** 只读预览，不执行回滚。 */
  public previewRollback(sessionId: string, label?: string) {
    return this.checkpoints.preview(sessionId, label);
  }

  public cancelCurrentRun(
    reason: 'user' | 'timeout' | 'shutdown' | { readonly custom: string } = 'user',
    sessionId?: string,
  ): void {
    this.loop.cancelCurrentRun(reason, sessionId);
  }

  public runningSessionIds(): string[] {
    return this.loop.runningSessionIds();
  }

  public reservedSessionIds(): string[] {
    return this.loop.reservedSessionIds();
  }

  public classifyInterjection(sessionId: string, text: string): Promise<InterjectionDecision | undefined> {
    return this.loop.classifyInterjection(sessionId, text);
  }

  public runTask(
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    sessionId?: string,
  ): Promise<AgentResult> {
    return this.loop.runTask(prompt, images, files, sessionId);
  }

  public resume(
    sessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    return this.loop.resume(sessionId, prompt, images, files);
  }

  public resumeSuspended(
    sessionId: string,
    commands: readonly ResumeCommand[],
  ): Promise<AgentResult> {
    return this.loop.resumeSuspended(sessionId, commands);
  }

  public fork(
    sourceSessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    return this.loop.fork(sourceSessionId, prompt, images, files);
  }

  public eventsOf(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.loop.eventsOf(sessionId);
  }

  public replay(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.loop.replay(sessionId);
  }
}
