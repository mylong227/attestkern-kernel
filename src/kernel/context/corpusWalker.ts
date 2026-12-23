/**
 * 语料目录遍历器（G8-c，2026-10-03 从 `ContextEngine` 抽出）。
 *
 * ## 为什么独立成文件
 *
 * ① **职责内聚**：遍历（忽略清单 + 三道上限 + 符号链接与文件类型过滤）与"检索/建索引"是两件事，
 * 前者可被后台索引、增量更新、诊断命令复用；
 * ② **铁律**：抽离前 `ContextEngine` 已达 890 行（上帝类门禁 500 行上限），
 * 本仓的正当修法是**拆类**而不是抬阈值；
 * ③ 同步与可让出两条路径必须**共用同一份闸门口径**（{@link CorpusWalkGate}），
 * 同文件才守得住这一点。
 *
 * ## 两条路径的关系
 *
 * - {@link CorpusWalker.walk}：同步（快、不让出；适合 CLI 一次性命令）；
 * - {@link CorpusWalker.walkAsync}：**可让出**（每若干目录项交回宏任务；适合服务端后台索引）。
 *
 * 两者产物**逐位相同**：两条驱动共用 {@link CorpusWalkGate} 的同一份判定与记账，只差
 * 「是否在目录项之间交回宏任务」。判据：`tests/unit/corpusWalkerEquivalence.test.ts`
 * （chunkEntries × limits 表）与 `tests/unit/nativeTokenAndYield.test.ts`。
 */
import { lstatSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { EventLoopYield } from '../util/api/scheduling.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { WorkspaceFileWalker } from '../util/api/workspaceFiles.ts';
import type { WalkLimits } from "./corpusWalker/walkLimits.ts";
export type { WalkLimits } from "./corpusWalker/walkLimits.ts";
export type { WalkOutcome } from "./corpusWalker/walkOutcome.ts";

import type { WalkOutcome } from "./corpusWalker/walkOutcome.ts";
import type { WalkState } from "./corpusWalker/walkState.ts";
import { CorpusWalkGate } from './corpusWalker/corpusWalkGate.ts';
import type { CorpusWalkFiles } from './corpusWalker/corpusWalkFiles.ts';
import type { WalkTarget } from './corpusWalker/walkTarget.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 语料目录遍历器（同步 + 可让出两条路径，共用同一份闸门口径）。 */
export class CorpusWalker {
  private readonly gate: CorpusWalkGate;

  public constructor(
    private readonly files: CorpusWalkFiles = { statSync, readdirSync, lstatSync },
    private readonly yieldTurn: () => Promise<void> = EventLoopYield.turn,
  ) {
    this.gate = new CorpusWalkGate(files);
  }

  /** 单次索引最多纳入的文件数（与 {@link WorkspaceFileWalker} 同口径，避免两套遍历器各说各话）。 */
  public static readonly MAX_FILES = WorkspaceFileWalker.DEFAULT_MAX_FILES;

  /**
   * 异步遍历的让出粒度（**跨目录累计**的目录项数，G8-c）：每处理这么多项就交回一次宏任务。
   *
   * 取 256 的依据：`src/`（925 文件）实测同步遍历约 54 ms，按 256 项切 ⇒ 单块约 10–15 ms，
   * 落在"单次不让出 ≤ 100 ms"的预算里且不至于让出过频（每次 `setImmediate` 往返有成本）。
   *
   * **必须跨目录累计**：真实源码树全是小目录，按"每目录"计数则永远到不了阈值 ⇒ 几乎不让出
   * （G8-c 首版就是这个缺陷，实测抓出：925 文件只让出 3 次、最长阻塞与同步持平）。
   */
  public static readonly WALK_ASYNC_CHUNK_ENTRIES = 256;

  /**
   * 单文件字节上限（512 KiB）：超过它的源码文件基本是生成物 / 打包产物 / 数据转储，
   * 对「符号地图」零价值，却会一次性吃掉几十上百 MB 堆——故策略性排除并计数上报。
   */
  public static readonly MAX_FILE_BYTES = 512 * 1024;

  /**
   * 语料总字节预算（32 MiB）。为什么必须有它：索引会把每个文件的**全文**与分词结果留在内存里
   * （`fileText` + BM25 文档），实测内存约为原始文本的 10~20 倍；只限文件数（2 万个 × 512 KiB）
   * 最坏仍可达 10 GB ⇒ 必须同时有总量闸。
   */
  public static readonly MAX_TOTAL_BYTES = 32 * 1024 * 1024;

  /** 全量（非 light）模式的总字节预算（5 MiB；比 light 更保守，因为全量解析驻留更多中间结构）。 */
  public static readonly MAX_TOTAL_BYTES_FULL = 5 * 1024 * 1024;

  /**
   * 同步遍历：忽略清单 + 三道上限 + 跳过符号链接。
   *
   * @param target 从 root 开始，向 out 追加相对 absRoot 的 POSIX 路径。
   * @param limits 上限覆盖（缺省取本类常量）。
   * @returns 截断标记与「因过大被排除的文件数」（调用方须如实转达，不得静默丢弃）。
   */
  public walk(target: WalkTarget, limits: WalkLimits = {}): WalkOutcome {
    const state = this.start(target, limits);
    this.walkInto(state, target.root);
    return CorpusWalker.outcome(state);
  }

  /**
   * **可让出**的目录遍历（G8-c）：与 {@link CorpusWalker.walk} **同口径、同产物**，
   * 但每 `chunkEntries` 个目录项交回一次宏任务。
   * @param target 遍历起点、基准和输出列表，语义同 walk。
   * @param limits 上限覆盖（缺省取本类常量）。
   * @param chunkEntries 让出粒度（**跨目录累计**的目录项数；缺省 {@link CorpusWalker.WALK_ASYNC_CHUNK_ENTRIES}）。
   * @returns 截断标记与「因过大被排除的文件数」（与 `walk` 同）。
   */
  public async walkAsync(
    target: WalkTarget,
    limits: WalkLimits = {},
    chunkEntries: number = CorpusWalker.WALK_ASYNC_CHUNK_ENTRIES,
  ): Promise<WalkOutcome> {
    const state = this.start(target, limits);
    await this.walkIntoAsync(state, target.root, { every: Math.max(1, chunkEntries), count: 0 });
    return CorpusWalker.outcome(state);
  }

  private static outcome(state: WalkState): WalkOutcome {
    return {
      truncated: state.truncated,
      skippedLargeFiles: state.skippedLarge,
      totalBytes: state.bytesTaken,
    };
  }

  /**
   * 校验遍历根可读且是目录（`walk` / {@link CorpusWalker.walkAsync} 共用）。
   *
   * 根不可读 / 不是目录 ⇒ **抛错**（而不是回空语料）：调用方（`CorpusIndexCache`）据此 fail-closed
   * 返回 null，`getRepoMapContext` 随之为 null。若在这里吞成「空语料」，坏路径会被伪装成
   * 「索引成功但没东西」——正是本仓反复治理的「静默失败」形态。
   * @param root 遍历起点（绝对路径）。
   * @returns 无返回值（不可读时抛错）。
   */
  private assertWalkRoot(root: string): void {
    let rootStat: ReturnType<CorpusWalkFiles['statSync']>;
    try {
      rootStat = this.files.statSync(root);
    } catch (error) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `语料根不可读：${String(root)}（${String(ErrorMessage.of(error))}）`,
      );
    }
    if (!rootStat.isDirectory()) {
      throw new AttestError(ErrorCode.NOT_FOUND, `语料根不是目录：${String(root)}`);
    }
  }

  /**
   * 构造遍历状态（`walk` 与 {@link CorpusWalker.walkIntoAsync} **共用同一份**口径，
   * 避免两条路径闸门不一致）。
   * @param target 本次遍历的路径和输出列表。
   * @param limits 上限覆盖（缺省取本类常量）。
   * @returns 遍历状态。
   */
  private start(target: WalkTarget, limits: WalkLimits): WalkState {
    this.assertWalkRoot(target.root);
    return {
      absRoot: target.absRoot,
      out: target.out,
      remaining: limits.maxFiles ?? CorpusWalker.MAX_FILES,
      bytesLeft: limits.maxTotalBytes ?? CorpusWalker.MAX_TOTAL_BYTES,
      maxFileBytes: limits.maxFileBytes ?? CorpusWalker.MAX_FILE_BYTES,
      truncated: false,
      skippedLarge: 0,
      bytesTaken: 0,
    };
  }

  /**
   * 递归遍历实现（忽略清单 + 三道上限 + 跳过符号链接）。
   *
   * 2026-11-08 审计 P2：逐项判定全部委托 {@link CorpusWalkGate}（原先与
   * {@link CorpusWalker.walkIntoAsync} 逐字重复），本驱动只保留「读目录 → 递归」骨架。
   *
   * @param state 遍历状态（就地更新）。
   * @param dir 当前目录。
   * @returns 无返回值。
   */
  private walkInto(state: WalkState, dir: string): void {
    // 截断检查下沉到循环内（入口检查在唯一调用链上不可达，属死防御）。
    for (const entry of this.gate.sortedEntries(dir)) {
      if (state.truncated) {
        return;
      }
      const decision = this.gate.step(state, dir, entry);
      if (decision === 'descend') {
        this.walkInto(state, join(dir, entry));
      } else if (decision === 'truncate') {
        return;
      }
    }
  }

  /**
   * **可让出的目录遍历**（G8-c）：与 {@link CorpusWalker.walkInto} **同一套判定**（共用
   * {@link CorpusWalkGate}），但每处理 `chunkEntries` 个目录项就交回一次宏任务
   * （{@link EventLoopYield.turn}）。
   *
   * ## 为什么需要（G8 的遗留）
   *
   * G8 把"逐文件解析"切成了块，但**目录遍历仍是同步段**：`src/`（925 文件）实测遍历约 54 ms，
   * 期间定时器/HTTP 回调被挡住。这 54 ms 虽短，却让"单次索引不让出超过 100 ms"这个上限**收不回来**——
   * 遍历 + 首块解析会叠加。本方法把那一段也切成可让出档。
   * @param state 遍历状态（就地更新）。
   * @param dir 当前目录。
   * @param progress 本次遍历的让出间隔和跨目录累计计数。
   * @returns 无返回值（异步）。
   */
  private async walkIntoAsync(
    state: WalkState,
    dir: string,
    progress: { readonly every: number; count: number },
  ): Promise<void> {
    for (const entry of this.gate.sortedEntries(dir)) {
      if (state.truncated) {
        return;
      }
      progress.count += 1;
      if (progress.count % progress.every === 0) {
        await this.yieldTurn();
      }
      const decision = this.gate.step(state, dir, entry);
      if (decision === 'descend') {
        await this.walkIntoAsync(state, join(dir, entry), progress);
      } else if (decision === 'truncate') {
        return;
      }
    }
  }
}
