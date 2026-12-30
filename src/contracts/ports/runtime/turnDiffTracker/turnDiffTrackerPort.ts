
/**
 * 回合级变更追踪端口（P1 解耦）。
 *
 * 原 `TurnDiffTracker`（core 类）被适配器 `adapters/diff/turnDiffHooks` 以 `import type`
 * 引用，构成 adapters→core 违规（门禁按导入路径计边）。抽到端口后适配器仅依赖此接口类型，
 * 实例由组合根注入；core 实现类 `implements` 本接口。
 *
 * **按会话分区（2026-11-11 审计 P1）**：追踪器是 runtime 级单实例，被同进程所有会话共享；
 * 旧实现只有一份 `baseline/current/valid` 状态，于是两个会话并发时，B 回合起点的 `reset()`
 * 会清掉 A 的基线（A 的 diff 漏掉已写文件、完成闸门被跳过），A 的写入甚至会被记进 B 的
 * `turn_diff` 事件（文件内容跨会话泄漏）。因此**每个方法都带 sessionId**：状态按会话隔离，
 * 任何会话的 reset/invalidate 不影响其它会话。
 */

/** 回合级变更追踪端口：累积可精确追踪的文件写入，回合结束产出 unified diff。 */
export interface TurnDiffTrackerPort {
  /** 提供当前补丁中各文件写后内容的 SHA-256，无法证明时不返回。 */
  changes?(sessionId: string): readonly { path: string; before: string | null; after: string | null }[] | undefined;
  postimageDigests?(sessionId: string): ReadonlyMap<string, string> | undefined;
  /**
   * 该会话本回合是否已登记该路径的写入前基线。
   *
   * 供工具钩子避免同回合对同一文件重复读盘；**基线本身由本端口持有**（唯一事实源），
   * 钩子不得自建第二份基线表——两份基线表若生命周期不同步，就会出现「回合 2 的 before
   * 是回合 1 之前的内容」这类跨回合错误（2026-10-03 清偿的 PROJECT_BOARD §3-2 缺陷）。
   * @param sessionId 会话 id（状态隔离键）。
   * @param path 文件路径。
   * @returns 已登记（含「文件不存在」记 null 的情形）时为 true。
   */
  hasBaseline(sessionId: string, path: string): boolean;
  /** 核对本次未报写入的目标是否仍等于上次已知内容，null 表示文件不存在。 */
  matchesDigest?(sessionId: string, path: string, digest: string | null): boolean;
  matchesCurrent?(sessionId: string, path: string, observed: string | null): boolean;
  /**
   * 登记写入前基线（工具执行**前**调用；同回合同路径只记首次）。
   * @param sessionId 会话 id（状态隔离键）。
   * @param path 文件路径。
   * @param before 写入前内容；文件不存在为 null。
   */
  recordBaseline(sessionId: string, path: string, before: string | null): void;
  /**
   * 登记写入后内容（工具执行**后**调用），baseline 侧取 {@link TurnDiffTrackerPort.recordBaseline}
   * 登记的值。
   * @param sessionId 会话 id（状态隔离键）。
   * @param path 文件路径。
   * @param after 写入后的完整内容，删除为 null。未登记基线的路径按新建文件处理。
   */
  noteBackup?(sessionId: string, path: string, digest: string): void;
  noteWrite(sessionId: string, path: string, after: string | null): void;
  /** 标记该会话本回合出现不可精确追踪的变更：清空并永久失效，直到该会话 `reset()`。 */
  invalidate(sessionId: string): void;
  /**
   * 该会话本回合变更文件数（含新建与改写）。
   * @param sessionId 会话 id（状态隔离键）。
   * @returns 已记账的路径数；失效后为 0。
   */
  changedCount(sessionId: string): number;
  /**
   * 该会话本回合的变更是否**仍可被精确追踪**（可选；缺省视为 true）。
   *
   * `false` ＝ 出现过 `invalidate()`（shell 重定向/脚本/依赖安装等无法逐文件归因的写），
   * 此时 `changedCount` 会被清成 0——但「0」只表示**没有可精确记账的变更**，不表示
   * 「没改过文件」。turn-end 完成闸门据此区分两者，避免 shell 写过文件却跳过验证。
   * @param sessionId 会话 id（状态隔离键）。
   * @returns 仍有效为 true。
   */
  isValid?(sessionId: string): boolean;
  /**
   * 产出该会话整回合 unified diff；无实质差异或已失效时返回 undefined。
   * @param sessionId 会话 id（状态隔离键）。
   * @returns unified diff；失效或无实质差异时为 undefined。
   */
  getUnifiedDiff(sessionId: string): string | undefined;
  /** 重置该会话（新回合开始）：恢复有效并清空基线/当前快照；其它会话状态不受影响。 */
  reset(sessionId: string): void;
}
