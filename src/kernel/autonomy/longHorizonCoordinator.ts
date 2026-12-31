/**
 * 长时程回合接线（2026-10-24）。
 *
 * 职责：把 {@link LongHorizonProtocol}（磁盘三件套）与真实回合生命周期连起来，且**不把历史塞回上下文**：
 *  - 开场（`begin`）：复杂任务或 `ATTESTKERN_LONG_HORIZON=1` 时 ensure 状态件，注入 4 行极简 primer；
 *  - 收尾（`finish`）：把本轮「用户提示 / 工具失败 / 验证是否通过」append 进 progress.md；
 *  - 完成闸门（`checklistFor`）：给 `TurnRunner` 套一层 {@link PreCompletionChecklist}。
 *
 * 开关（显式、可审计）：
 *  - `ATTESTKERN_LONG_HORIZON=1` 强制开；`=0` 强制关（复杂任务也不开）；
 *  - 未设置时按 `TaskComplexityClassifier.complex` 自动判定；
 *  - `ATTESTKERN_LONG_HORIZON_TASK` 显式任务 slug；`ATTESTKERN_LONG_HORIZON_VERIFY` 显式验证命令。
 *
 * 边界：本类只做「读状态 → 写一行进度」，不做压缩、不摘要历史；verify 失败只记录，不改变
 * 回合成功/失败判定（判定仍归 `TurnRunner` 的完成闸门与 `truncated` 语义）。
 */
import type { CompletionGate } from '../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { TestCommandRunner } from '../../contracts/ports/runtime/testCommandRunner.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { LongHorizonProtocol, type LongHorizonFeature } from './longHorizonProtocol.ts';
import type { LongHorizonCoordinatorOptions } from "./longHorizonCoordinator/longHorizonCoordinatorOptions.ts";
import { TaskComplexityClassifier } from '../core/api/workflow.ts';
import { PreCompletionChecklist } from './preCompletionChecklist.ts';
import type { SessionRecorder } from '../core/api/session.ts';
import { ToolCallPairs } from '../core/api/workflow.ts';
export type { LongHorizonCoordinatorOptions } from "./longHorizonCoordinator/longHorizonCoordinatorOptions.ts";
export type { LongHorizonToolFailures } from "./longHorizonCoordinator/longHorizonToolFailures.ts";
export type { LongHorizonTurnRecord } from "./longHorizonCoordinator/longHorizonTurnRecord.ts";

import type { LongHorizonTurnRecord } from "./longHorizonCoordinator/longHorizonTurnRecord.ts";
import type { LongHorizonToolFailures } from "./longHorizonCoordinator/longHorizonToolFailures.ts";

/** 失败工具名记录上限。 */
const MAX_FAILED_TOOL_NAMES = 8;

/**
 * 长时程回合协调器（每会话一份，进程内持有）。
 */
export class LongHorizonCoordinator {
  /** 工作区根。 */
  private readonly workspaceRoot: string;
  /** 沙箱端口（验证命令门禁；缺省不过沙箱＝历史直连形态）。 */
  private readonly sandbox: SandboxPort | undefined;
  private readonly withBudget: CompletionGate['withBudget'];
  private readonly verificationRunner: TestCommandRunner | undefined;
  private readonly observeRevision: CompletionGate['observeRevision'];
  private readonly evidence: LongHorizonCoordinatorOptions['evidence'];
  /** 生效环境。 */
  private readonly env: NodeJS.ProcessEnv;
  /** 可注入时钟。 */
  private readonly now: (() => number) | undefined;
  /** 会话 id → 本轮记录（回合结束删除，不跨回合持有状态）。 */
  private readonly records = new Map<string, LongHorizonTurnRecord>();

  /**
   * @param options 工作区、生效环境（必填）与时钟。
   */
  public constructor(options: LongHorizonCoordinatorOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.sandbox = options.sandbox;
    this.verificationRunner = options.verificationRunner;
    this.withBudget = options.withBudget;
    this.observeRevision = options.observeRevision;
    this.evidence = options.evidence;
    this.env = options.env;
    this.now = options.now;
  }

  /**
   * 判定长时程协议是否启用（显式开关优先，其次任务复杂度）。
   * @param prompt 本轮用户提示。
   * @param env 进程环境（必填；阶段4-d-5 起 core 不再缺省读进程 env）。
   * @returns 启用为 true。
   */
  public static enabled(prompt: string, env: NodeJS.ProcessEnv): boolean {
    const flag = env[ENV.longHorizon];
    if (flag === '1') return true;
    if (flag === '0') return false;
    return TaskComplexityClassifier.assess(prompt).complex;
  }

  /**
   * 回合开场：ensure 状态件并注入极简 primer（已在本轮记录的会话直接复用）。
   * @param prompt 本轮生效的用户提示。
   * @param recorder 会话记录器（primer 写成 system 事件）。
   * @param sessionId 会话 id。
   * @returns 是否已启用并注入（未启用/状态件不可用时 false）。
   */
  public begin(prompt: string, recorder: SessionRecorder, sessionId: string): boolean {
    const existing = this.records.get(sessionId);
    if (existing === undefined && !LongHorizonCoordinator.enabled(prompt, this.env)) {
      return false;
    }
    const protocol = existing?.protocol ?? this.buildProtocol(prompt, sessionId);
    const ensured = existing === undefined ? protocol.ensure() : { ok: true };
    if (!ensured.ok) {
      return false;
    }
    const record: LongHorizonTurnRecord = existing ?? {
      protocol,
      prompt,
      startedAt: this.now?.() ?? Date.now(),
    };
    this.records.set(sessionId, record);
    const primer = protocol.renderPrimer();
    if (primer !== '') {
      recorder.system(primer);
    }
    return true;
  }

  /**
   * 回合收尾：把本轮用户提示 / 工具失败 / 验证结论追加到 progress.md（失败不抛）。
   * @param sessionId 会话 id。
   * @param recorder 会话记录器（提供本回合事件切片与验证状态）。
   * @returns 无返回值。
   */
  public async finish(
    sessionId: string, recorder: SessionRecorder, signal?: AbortSignal | undefined,
  ): Promise<void> {
    const record = this.records.get(sessionId);
    this.records.delete(sessionId);
    if (record === undefined) {
      return;
    }
    try {
      const failures = LongHorizonCoordinator.toolFailuresOf(recorder.eventsSinceTurnStart());
      const state = record.protocol.read();
      const elapsedMs = Math.max(0, (this.now?.() ?? Date.now()) - record.startedAt);
      const note = `回合结束（耗时 ${String(Math.round(elapsedMs / 1000))}s）`;
      const verify = signal?.aborted ? undefined : await record.checklist?.progress(signal);
      if ((!verify && state.verifyCommand === undefined) || signal?.aborted === true) {
        record.protocol.appendProgress({
          userPrompt: record.prompt,
          toolFailures: failures.count,
          failedTools: failures.names,
          verify: 'skipped',
          verifyDetail: signal?.aborted === true ? '回合已取消' : '未配置 verifyCommand',
          note,
        });
        return;
      }
      record.protocol.appendProgress({
        userPrompt: record.prompt,
        toolFailures: failures.count,
        failedTools: failures.names,
        verify: verify?.state ?? 'not-run',
        verifyDetail: verify?.reason ?? '未执行验证',
        note,
      });
    } catch {
      // 进度是增强：写盘/验证失败绝不掩盖回合本身的异常与结果。
    }
  }

  /**
   * 为 `TurnRunner` 组装完成闸门：在既有闸门外层补一道「先验证再结束」。
   * @param sessionId 会话 id。
   * @param inner 既有完成闸门（可缺省）。
   * @param lastFailure 写时自验证的最近失败读取器（可缺省）。
   * @returns 包装后的闸门；本会话未启用长时程协议时原样返回 `inner`。
   */
  public checklistCommand(sessionId: string): string | undefined {
    return this.records.get(sessionId)?.protocol.read().verifyCommand;
  }

  public checklistFor(
    sessionId: string,
    inner?: CompletionGate | undefined,
    lastFailure?: ((sessionId: string) => string | undefined) | undefined,
  ): CompletionGate | undefined {
    const record = this.records.get(sessionId);
    if (record === undefined) {
      return inner;
    }
    record.checklist ??= new PreCompletionChecklist({
      protocol: record.protocol,
      withBudget: inner?.withBudget ?? this.withBudget,
      observeRevision: this.observeRevision,
      evidence: this.evidence,
      ...(inner !== undefined ? { inner } : {}),
      ...(lastFailure !== undefined ? { lastFailure } : {}),
    });
    return record.checklist;
  }

  /**
   * 本会话当前的功能清单（只读；未启用/未初始化时为空）。
   * @param sessionId 会话 id。
   * @returns 功能数组（可供 UI/测试查看，不修改状态）。
   */
  public featuresOf(sessionId: string): readonly LongHorizonFeature[] {
    return this.records.get(sessionId)?.protocol.read().features ?? [];
  }

  /**
   * 构造本轮协议（slug/verify 来自显式 env，缺省按会话 id 派生）。
   * @param prompt 本轮用户提示。
   * @param sessionId 会话 id。
   * @returns 协议实例。
   */
  private buildProtocol(prompt: string, sessionId: string): LongHorizonProtocol {
    const explicitSlug = this.env[ENV.longHorizonTask];
    const slug =
      explicitSlug !== undefined && LongHorizonProtocol.isValidSlug(explicitSlug) ? explicitSlug : LongHorizonProtocol.slugFor(sessionId);
    const verifyCommand = this.env[ENV.longHorizonVerify];
    return new LongHorizonProtocol({
      workspaceRoot: this.workspaceRoot,
      slug,
      title: LongHorizonProtocol.titleOfPrompt(prompt),
      ...(verifyCommand !== undefined && verifyCommand.trim() !== ''
        ? { verifyCommand: verifyCommand.trim() }
        : {}),
      seedFeatures: LongHorizonProtocol.seedFeaturesFromPrompt(prompt),
      sessionId,
      verificationRunner: this.verificationRunner,
      ...(this.sandbox !== undefined ? { sandbox: this.sandbox } : {}),
      ...(this.now !== undefined ? { now: this.now } : {}),
    });
  }

  /**
   * 统计本回合工具失败（配对 `tool_call.name` 与 `tool_result.ok === false`）。
   *
   * 2026-11-08 审计 P2：配对索引改由 {@link ToolCallPairs} 统一提供（此前是四处手写副本之一）。
   * 本方法保留自己的语义——只看显式 `ok === false`（`ok` 缺省的旧存档不算失败）、
   * 未知调用归 `'unknown'`、名字去重后按 `MAX_FAILED_TOOL_NAMES` 裁剪。
   * @param events 本回合事件切片。
   * @returns 失败次数与去重后的工具名。
   */
  public static toolFailuresOf(events: readonly SessionEvent[]): LongHorizonToolFailures {
    const pairs = ToolCallPairs.of(events);
    return {
      count: pairs.failedCount(),
      names: pairs.failedNames().slice(0, MAX_FAILED_TOOL_NAMES),
    };
  }
}
