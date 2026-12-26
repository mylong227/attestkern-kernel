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
      let worktree: Worktree | undefined;
      let result: SubagentResult;
      try {
        // 每个子智能体独立隔离文件系统（git worktree，失败降级为目录拷贝）。
        // 取消信号透传：worktree 创建原先是「无超时 + 无取消 + 卡在并发闸门内」的组合，
        // 一个挂住的创建会把整个回合永久黑洞（2026-10-01 审计）。
        //
        // 2026-12-12 CR R4/p09-6：创建也必须在 try 内——取消/拷贝失败（cpSync EACCES/ENOSPC）
        // 原先直接 reject 整个 run（与「执行异常均转为 ok:false 结果」的契约相反），
        // 调用方拿不到可渲染的失败结果，`runAll` 的兄弟结果也会被整体丢弃。
        worktree = await worktreeOps.createWorktree(
          this.ports.workspaceRoot,
          Id.id('wt'),
          request.signal,
        );
        const isolatedPorts = this.isolatedPortsFor(worktree.path);
        // copy 模式（git 不可用/失败）：改动**无法**采集为 patch（没有 git 可比），
        // 故按 fail-closed 直接**禁止写类工具**——宁可让子代理明确说"我改不了代码"，
        // 也不要让它改完之后改动静默消失（看板 §8.1）。
        const effective =
          worktree.isolated === 'copy'
            ? SubagentToolScope.writeForbidden(
                request,
                this.ports.tools.list().map((definition) => definition.name),
              )
            : request;
        result = await new SubagentRunner(isolatedPorts, this.maxSteps()).run(effective);
        this.tree.link(request.parentSessionId, result.sessionId, request.callId);
        if (worktree.isolated === 'copy') {
          result = { ...result, writesForbidden: true };
        }
      } catch (error) {
        result = CancelledError.is(error)
          ? this.failure(request, CANCELLED_BY_PARENT_MESSAGE)
          : this.failure(request, ErrorMessage.of(error));
      }
      // 创建失败（没有工作树）时直接返回失败结果：无树可采集/清理。
      if (worktree === undefined) {
        return result;
      }
      // 清理**之前**把改动取出来（看板 §8.1）：`cleanup()` 是 `worktree remove --force` + `branch -D`，
      // 不先采集就是静默丢弃。采集失败也必须**显式标记**（`writesUnrecoverable`），绝不静默。
      // 2026-11-10 内存审计：采集/持久化/清理全部收进 try/finally——旧实现 cleanup 抛错
      // （Windows 文件被占用时 `rm` 会 EPERM）会让本方法直接 reject（违背「不抛给调用方」
      // 契约），且后续的协调器 forget 被跳过。
      try {
        const withWrites = await this.attachWrites(worktree, result);
        // VER-04：子代轨迹持久化（cleanup 会删掉隔离树里的子代存储，必须在清理前落父存储）。
        return await this.persistTrace(withWrites);
      } finally {
        try {
          await worktree.cleanup();
        } catch (error) {
          log.warn('worktree.cleanup.failed', {
            path: worktree.path,
            error: ErrorMessage.of(error),
          });
        }
        // 工作树已删除：进程级文件协调器也必须忘掉，否则每个子代理任务都永久留下一份
        // 账本（含最多 16 MiB 基线正文）与锁表（2026-11-10 内存审计）。
        WorkspaceFileCoordinator.forget(worktree.path);
      }
    });
  }

  /**
   * 子代端口视图：工作区根换到隔离树，**并按同一个根 rescope 沙箱**。
   *
   * 2026-12-12 CR R4/p09-1：只换 `workspaceRoot` 不换 `sandbox` 时，`ToolGate` / `StepRunner` /
   * EffectExecutor 仍按父根裁决「子根写操作」——隔离树之外的写入可被放行，而父级被告知
   * 「主工作区尚未改动」。这里照 `WorkflowIsolatedRun` 的样板把 sandbox 一起放进 ports；
   * 无法 rescope 的实现显式告警（不静默假装已隔离）。
   * @param root 隔离工作树根。
   * @returns 子代端口视图。
   */
  private isolatedPortsFor(root: string): SubagentExecutionPorts {
    const rescoped = this.ports.sandbox.rescope?.(root);
    if (rescoped !== undefined) {
      return { ...this.ports, workspaceRoot: root, sandbox: rescoped };
    }
    // 只有「真能包装命令」的后端才有隔离承诺可破坏；纯策略档本来就不隔离，不必刷告警。
    if (this.ports.sandbox.wrapCommand !== undefined) {
      log.warn('subagent.sandbox.notRescoped', {
        root,
        hint: `沙箱后端支持命令包装但不支持按根重建，子代沿用父根边界；隔离树之外的写入可能被父根规则放行`,
      });
    }
    return { ...this.ports, workspaceRoot: root };
  }

  /**
   * 子代理轨迹持久化（VER-04）：把子代事件写进父存储的独立 session 文件。
   *
   * 为什么必须在这里做：子代 storage 被重定位到隔离工作树 `.attestkern-storage`，worktree
   * cleanup 会把它删掉；`SubagentEventBridge` 只在内存。清理前落一份到父存储，
   * `--session <childId>` / `trace read` 才查得到，审计链不在子代理处断掉。
   * @param result 子代理结果（含 events）。
   * @returns 原结果（持久化失败只告警，不改变任务成败）。
   */
  private async persistTrace(result: SubagentResult): Promise<SubagentResult> {
    if (result.events === undefined || result.events.length === 0) {
      return result;
    }
    try {
      await this.ports.storage.save(result.sessionId, result.events);
    } catch (error) {
      log.warn('subagent.trace.persist_failed', {
        sessionId: result.sessionId,
        error: ErrorMessage.of(error),
      });
    }
    return result;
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
  private async attachWrites(worktree: Worktree, result: SubagentResult): Promise<SubagentResult> {
    if (worktree.isolated === 'copy') {
      return result;
    }
    try {
      const changes = await worktreeOps.collectChanges(worktree.path);
      if (changes.files.length === 0) {
        return result;
      }
      const artifact = await worktreeOps.persistChanges(
        this.ports.workspaceRoot,
        result.sessionId,
        changes,
      );
      log.warn('subagent.writes.isolated', {
        sessionId: result.sessionId,
        files: changes.files.length,
        patchPath: artifact.relativePath,
        hint: `子代理写入落在隔离工作树，主工作区未改动；如需采纳请 git apply 该 patch`,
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
