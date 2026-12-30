import { createHash } from 'node:crypto';
import type { TurnDiffTrackerPort } from '../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import { unifiedDiff } from '../../foundation/unifiedDiff.ts';
import type { TurnDiffState } from "./turnDiffTracker/turnDiffState.ts";

/**
 * 回合级变更追踪（**按会话分区**）。
 *
 * 内存累积每个会话本回合内**可精确追踪**的文件写入（write_file / apply_patch），回合结束产出
 * unified diff。关键约束：一旦出现无法精确追踪的变更（例如 shell 直接改文件），立刻
 * `invalidate(sessionId)` 且该会话本回合**不再产出 diff**——宁可不给，也不给一份不完整、
 * 会误导人的差异。
 *
 * 为什么按会话分区（2026-11-11 审计 P1）：本类是 runtime 级单实例，被同进程所有会话共享
 * （`runtime.turnDiff` + 构造期绑定的 hooks）。旧实现只有一份状态：任一会话回合末的
 * `reset()` 会清掉另一会话正在累积的基线，跨会话写入还会互相串进对方的 `turn_diff`。
 */
export class TurnDiffTracker implements TurnDiffTrackerPort {
  /** 会话 id → 该会话的回合状态（`reset()` 时整项删除，不在长进程里累积）。 */
  private readonly sessions = new Map<string, TurnDiffState>();

  /**
   * 取该会话的状态（不存在则建）。
   * @param sessionId 会话 id。
   * @returns 该会话的可变状态。
   */
  private stateOf(sessionId: string): TurnDiffState {
    const existing = this.sessions.get(sessionId);
    if (existing !== undefined) return existing;
    const created: TurnDiffState = { baseline: new Map(), current: new Map(), backups: new Map(), valid: true };
    this.sessions.set(sessionId, created);
    return created;
  }

  /**
   * 该会话是否仍可产出可信 diff。
   * @param sessionId 会话 id。
   * @returns 未发生不可追踪变更时为 true；invalidate 后恒为 false。
   */
  public isValid(sessionId: string): boolean {
    return this.stateOf(sessionId).valid;
  }

  public changes(sessionId: string) {
    const state = this.sessions.get(sessionId);
    if (!state?.valid) return undefined;
    const digest = (content: string | null) => content === null ? null : createHash('sha256').update(content).digest('hex');
    return [
      ...Array.from(state.backups, ([path, after]) => ({ path, before: null, after })),
      ...Array.from(state.current, ([path, after]) => ({
        path, before: digest(state.baseline.get(path) ?? null), after: digest(after),
      })),
    ];
  }

  public noteBackup(sessionId: string, path: string, digest: string): void {
    const state = this.stateOf(sessionId);
    if (state.valid) state.backups.set(path, digest);
  }

  public postimageDigests(sessionId: string): ReadonlyMap<string, string> | undefined {
    const state = this.sessions.get(sessionId);
    if (!state?.valid || !state.current.size) return undefined;
    const digests = new Map<string, string>();
    for (const [path, text] of state.current) {
      // 文件缺失没有内容摘要，不能把空文件的摘要当成删除的证据。
      if (text === null) return undefined;
      digests.set(path, createHash('sha256').update(text).digest('hex'));
    }
    return digests;
  }

  /**
   * 该会话本回合变更文件数。
   * @param sessionId 会话 id。
   * @returns current 表中的路径数（含新建与改写）。
   */
  public changedCount(sessionId: string): number {
    return this.stateOf(sessionId).current.size;
  }

  /**
   * 该会话本回合是否已登记该路径的写入前基线。
   * @param sessionId 会话 id。
   * @param path 文件路径。
   * @returns 已登记（含记为 null 的「文件不存在」）时为 true。
   */
  public hasBaseline(sessionId: string, path: string): boolean {
    return this.stateOf(sessionId).baseline.has(path);
  }

  /** 未报写入的补丁目标必须仍等于本回合最近一次确认的内容。 */
  public matchesDigest(sessionId: string, path: string, digest: string | null): boolean {
    const state = this.sessions.get(sessionId);
    if (!state?.valid) return false;
    const text = state.current.has(path) ? state.current.get(path) : state.baseline.get(path);
    return text !== undefined && (text === null ? null : createHash('sha256').update(text).digest('hex')) === digest;
  }

  public matchesCurrent(sessionId: string, path: string, observed: string | null): boolean {
    const state = this.sessions.get(sessionId);
    if (!state?.valid) return false;
    return (state.current.has(path) ? state.current.get(path) : state.baseline.get(path)) === observed;
  }

  /**
   * 登记写入前基线（工具执行前调用；同回合同路径只记首次）。
   *
   * 基线由本类**唯一持有**：工具钩子只负责「读一次盘」，不再自建第二份基线表——两份表若
   * 生命周期不同步（旧实现里钩子的表在 `reset()` 时不清理），回合 2 的 diff before 侧会是
   * 回合 1 之前的内容，`turn_diff` 事件呈现跨回合累计差异（PROJECT_BOARD §3-2）。
   * @param sessionId 会话 id。
   * @param path 被写入的文件路径。
   * @param before 写入前内容快照；新建文件为 null。
   * @returns 无返回值。
   */
  public recordBaseline(sessionId: string, path: string, before: string | null): void {
    // 失效后拒绝写入（2026-10-03 修）：`invalidate()` 的语义是「清空并永久失效」，失效后的
    // 记账注定进不了 diff，却会把 `changedCount` 从 0 抬成非 0——turn-end 完成闸门据此误判
    // 「本回合改过文件」而平白跑一次验证。
    const state = this.stateOf(sessionId);
    if (!state.valid) {
      return;
    }
    if (!state.baseline.has(path)) {
      state.baseline.set(path, before);
    }
  }

  /**
   * 记录一次精确写入（baseline 侧取 {@link TurnDiffTracker.recordBaseline} 登记的值）。
   * @param sessionId 会话 id。
   * @param path 被写入的文件路径。
   * @param after 写入后的完整内容，删除为 null。
   * @returns 无返回值。
   */
  public noteWrite(sessionId: string, path: string, after: string | null): void {
    // 失效后拒绝写入（理由同上）。
    const state = this.stateOf(sessionId);
    if (!state.valid) {
      return;
    }
    // 未登记基线 ⇒ 按新建文件处理：与历史口径一致（缺失基线当空串，即「此前不存在」）。
    // 已登记则**保持首次值**，同回合多次写只暴露净差异。
    if (!state.baseline.has(path)) {
      state.baseline.set(path, null);
    }
    if (state.baseline.get(path) === after) state.current.delete(path);
    else state.current.set(path, after);
  }

  /** 标记该会话本回合出现不可精确追踪的变更：清空并永久失效，直到该会话 `reset()`。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public invalidate(sessionId: string): void {
    const state = this.stateOf(sessionId);
    state.valid = false;
    state.baseline.clear();
    state.backups.clear();
    state.current.clear();
  }

  /** 重置该会话（新回合开始）：恢复有效并清空基线/当前快照；其它会话状态不受影响。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public reset(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /**
   * 该会话本回合变更文件路径（字典序，保证渲染顺序稳定）。
   * @param sessionId 会话 id。
   * @returns 排序后的变更路径数组。
   */
  public changedPaths(sessionId: string): readonly string[] {
    return [...this.stateOf(sessionId).current.keys()].sort();
  }

  /**
   * 产出该会话整回合 unified diff；无实质差异或已失效时返回 undefined。
   * @param sessionId 会话 id。
   * @returns 各文件 diff 按字典序拼接的 unified diff；失效或无实质差异时为 undefined。
   */
  public getUnifiedDiff(sessionId: string): string | undefined {
    const state = this.stateOf(sessionId);
    if (!state.valid || state.current.size === 0) {
      return undefined;
    }
    const parts: string[] = [];
    for (const path of this.changedPaths(sessionId)) {
      const before = state.baseline.get(path);
      const after = state.current.get(path);
      if (before === undefined || after === undefined) return undefined;
      // 空文件增删没有行差异，仍须给审查者明确的路径和操作。
      if (before === null && after === '') parts.push(`--- /dev/null\n+++ b/${path}`);
      else if (before === '' && after === null) parts.push(`--- a/${path}\n+++ /dev/null`);
      else parts.push(unifiedDiff.renderUnifiedDiff(path, before ?? '', after ?? ''));
    }
    return parts.join('\n');
  }
}
