import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { ConcurrencyLimiter } from '../autonomy/concurrencyLimiter.ts';
import { SubagentToolScope } from './subagentToolScope.ts';
import { log } from '../util/api/logging.ts';
import { Id } from '../util/api/identifiers.ts';
import { SubagentRunner } from './subagentRunner.ts';
import { worktreeOps, type Worktree } from './worktreeOps.ts';
import { WorkspaceFileCoordinator } from '../adapters/tool/api/workspace.ts';
import { CancelledError } from '../../foundation/cancelledError.ts';

import type { SubagentOptions, SubagentRequest, SubagentResult } from './subagentTypes.ts';
import {
  CANCELLED_BY_PARENT_MESSAGE,
  DEFAULT_MAX_CONCURRENCY,
  DEFAULT_MAX_DEPTH,
  DEFAULT_SUBAGENT_MAX_STEPS,
} from './subagentTypes.ts';
import type { SubagentExecutionPorts } from '../../contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SubagentTreePort } from '../../contracts/ports/subagent/subagentTreePort.ts';
import { SubagentTree } from './subagentTree.ts';
import { DelegatedSandbox } from './delegatedSandbox.ts';
import { SubagentHandoffJournal } from './subagentHandoffJournal.ts';

/**
 * @beta
 * 子智能体编排器：深度限制 + 并发限流 + 父子关系记录。
 *
 * 三道约束缺一不可：
 * - 深度限制：杜绝无限套娃（与工具视图剔除 subagent 形成双重保险）；
 * - 并发限流：所有子代共享进程内资源（模型/存储/FFI 内核），无闸门会被长任务拖垮；
 * - 父子树：失败与耗时可追溯到具体子会话，否则子智能体是黑盒。
 */
export class SubagentOrchestrator {
  private readonly limiter: ConcurrencyLimiter;

  /** 父子树（alpha.21：可注入宿主实现，缺省内核 `SubagentTree`）。 */
  private readonly tree: SubagentTreePort;

  public constructor(
    private readonly ports: SubagentExecutionPorts,
    private readonly options: SubagentOptions = {},
    tree?: SubagentTreePort,
  ) {
    this.tree = tree ?? new SubagentTree();
    // 非法并发上限 fail-closed（`--subagent-concurrency 0` 会让闸门永不放行 ⇒ 每个子代理永久挂起）。
    this.limiter = new ConcurrencyLimiter(
      ConcurrencyLimiter.requireConcurrencyLimit(
        options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
        'subagentConcurrency',
      ),
    );
  }

  /** 执行单个子任务（深度超限 / 父已取消 / 执行异常均转为 ok:false 结果，不抛给调用方）。 */
  public async run(request: SubagentRequest): Promise<SubagentResult> {
    if (request.depth >= this.maxDepth()) {
      return this.failure(
        request,
        `子智能体派生深度已达上限 ${String(this.maxDepth())}（当前 depth=${String(request.depth)}）`,
      );
    }
    // 父会话已取消：连并发槽位都不必等，直接 fail-closed（不建隔离工作树、不进模型调用）。
    if (this.cancelled(request)) {
      return this.failure(request, CANCELLED_BY_PARENT_MESSAGE);
    }
    return this.limiter.run(async () => {
      // 排队期间父可能已取消：拿到槽位后再判一次，避免「等到槽位才发现该收工」。
      if (this.cancelled(request)) {
        return this.failure(request, CANCELLED_BY_PARENT_MESSAGE);
      }
      const journal = new SubagentHandoffJournal(this.ports, request, this.maxSteps());
      let worktree: Worktree;
      try {
        await journal.start();
        worktree = await worktreeOps.createWorktree(this.ports.workspaceRoot, journal.id, request.signal);
      } catch (error) {
        return this.failedRun(request, error);
      }
      const scope = new DelegatedSandbox(this.ports.sandbox, worktree.path);
      let saved: SubagentResult;
      let released = false;
      try {
        journal.observe(worktree, scope);
        const readOnly = worktree.isolated === 'copy' || scope.unbound;
        const ports = { ...this.ports, workspaceRoot: worktree.path, sandbox: scope.sandbox,
          elevatedSandbox: scope.sandbox, native: undefined };
        let result: SubagentResult;
        try {
          const effective = readOnly
            ? SubagentToolScope.writeForbidden(request, this.ports.tools.list().map(item => item.name),
              scope.unbound ? 'unbound' : 'copy') : request;
          result = await new SubagentRunner(ports, this.maxSteps(), journal.grant.bind(journal)).run(effective);
        } catch (error) {
          result = this.failedRun(request, error);
        }
        this.tree.link(request.parentSessionId, result.sessionId, request.callId);
        const captured = readOnly ? { ...result, writesForbidden: true }
          : await this.attachWrites(worktree, result, journal);
        saved = await journal.save(captured, journal.collect(captured, worktree, scope));
      } finally {
        scope.release();
        try {
          await worktree.cleanup();
          released = !worktree.cleanupFailed?.();
        } catch {
          log.warn('worktree.cleanup.failed', { id: journal.id });
        }
        WorkspaceFileCoordinator.forget(worktree.path);
      }
      return journal.save(saved, { ...saved.handoff!, release: released ? 'released' : 'failed' });
    });
  }

  private failedRun(request: SubagentRequest, error: unknown): SubagentResult {
    return CancelledError.is(error) || this.cancelled(request)
      ? this.failure(request, CANCELLED_BY_PARENT_MESSAGE)
      : this.failure(request, ErrorMessage.of(error));
  }

  /**
   * 采集隔离工作树里的改动并挂到结果上（清理前的最后一步）。
   *
   * 为什么要有它：子代理的写入原先随工作树一起被删掉——父代理收到 `ok:true` 却拿不到任何改动，
   * 这是"假成功 + 静默数据丢失"。现在把 patch 落到 `.attestkern/subagent-patches/`（gitignored）
   * 并把文件清单/路径回传，父级或用户可 `git apply` 取回。
   *
   * 全部 fail-soft + fail-closed 标记：采集/落盘异常只告警并把 `writesUnrecoverable` 置真
   * （子任务本身不该因为"取不回改动"而失败，但**必须**让父级知道改动丢了）。
   *
   * copy 模式**不做采集**：该模式下写类工具已被 {@link SubagentToolScope.writeForbidden} 禁止，且没有 git 可比，
   * 若仍去采集会因 `git` 报错而把"本就没改动"误报成"改动丢了"（假警报会稀释真警报）。
   * @param worktree 隔离工作树。
   * @param result 子代理结果。
   * @returns 挂了改动信息的结果（无改动时原样返回）。
   */
  private async attachWrites(worktree: Worktree, result: SubagentResult, journal: SubagentHandoffJournal): Promise<SubagentResult> {
    try {
      const changes = await worktreeOps.collectChanges(worktree.path, journal.base);
      if (changes.files.length === 0) {
        return result;
      }
      const artifact = await worktreeOps.persistChanges(
        this.ports.workspaceRoot,
        result.sessionId,
        changes,
      );
      journal.patch(artifact.digest);
      log.warn('subagent.writes.isolated', {
        sessionId: result.sessionId,
        files: changes.files.length,
        patchPath: artifact.relativePath,
        hint: '主工作区未改动，采纳候选需要宿主审批和父级验收',
      });
      return {
        ...result,
        changedFiles: changes.files,
        patchPath: artifact.relativePath,
        patchBytes: artifact.bytes,
        ...(changes.truncated ? { patchTruncated: true } : {}),
      };
    } catch (error) {
      log.warn('subagent.writes.captureFailed', {
        sessionId: result.sessionId,
        error: ErrorMessage.of(error),
        hint: `改动确实存在但取不回来；已把 writesUnrecoverable 置真，绝不静默`,
      });
      return { ...result, writesUnrecoverable: true };
    }
  }

  /**
   * 父会话是否已取消（未注入取消信号时恒为 false）。
   * @param request 子任务请求（其 signal 来自父会话取消令牌）
   * @returns 已取消为 true
   */
  private cancelled(request: SubagentRequest): boolean {
    return request.signal?.aborted === true;
  }

  /**
   * 批量并发执行（受同一并发闸门约束，先到先服务）。
   *
   * 2026-12-12 CR R4/p09-6：用 `allSettled` 归并——`Promise.all` 只 reject 第一个，
   * 其余兄弟子代理继续在跑而结果被整体丢弃（无账本、调用方也看不到谁失败）。
   * `run` 自身已不抛错，这里是第二道兜底：任何 reject 都转成同形的失败结果。
   * @param requests 子任务请求。
   * @returns 与请求同序的结果（失败项为 `ok:false` 结果，不丢失）。
   */
  public async runAll(requests: readonly SubagentRequest[]): Promise<readonly SubagentResult[]> {
    const settled = await Promise.allSettled(requests.map((request) => this.run(request)));
    return settled.map((entry, index) => {
      if (entry.status === 'fulfilled') {
        return entry.value;
      }
      const request = requests[index];
      return this.failure(
        request ?? { task: '', parentSessionId: '', depth: 0 },
        ErrorMessage.of(entry.reason),
      );
    });
  }

  /** 某会话直接派生的子会话 ID（父子树，观测/审计用）。 */
  public childrenOf(parentSessionId: string): readonly string[] {
    return this.tree.childrenOf(parentSessionId);
  }

  /** 当前并发上限。 */
  public maxConcurrency(): number {
    return this.limiter.limitOf();
  }

  /** 当前最大派生深度。 */
  public maxDepth(): number {
    return this.options.maxDepth ?? DEFAULT_MAX_DEPTH;
  }

  /** 单个子智能体的步数上限。 */
  public maxSteps(): number {
    return this.options.maxSteps ?? DEFAULT_SUBAGENT_MAX_STEPS;
  }

  /** 构造失败结果（保留深度与父子关系，便于定位）。 */
  private failure(request: SubagentRequest, error: string): SubagentResult {
    return {
      ok: false,
      sessionId: Id.id('sess'),
      output: '',
      steps: 0,
      durationMs: 0,
      depth: request.depth,
      events: [],
      error,
    };
  }
}
