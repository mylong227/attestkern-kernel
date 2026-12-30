import type { TextCodec } from '../textCodec.ts';
import type { SessionEvent } from '../../runtime/event/sessionEvent.ts';

/**
 * 存储端口：会话事件持久化的统一插口（可换后端：内存/文件/SQLite/云）。
 */
export interface StoragePort {
  /** 可同步证明本进程缓存仍对应同一份存档的身份。每次写入都须更换，无法证明时不提供。 */
  historyToken?(sessionId: string): symbol | undefined;
  /** Apply the backend at-rest protection to durable rollback recovery state. */
  readonly journalCodec?: TextCodec;
  /**
   * 同会话的独立调用串行。在 operation 返回前，本调用链对同一会话的 load/save/append、
   * 嵌套 withSessionLock 及 rewind 必须可重入，返回或抛错后释放并撤销重入资格。
   * 不得以全局持锁标记授权其他调用者。不同会话的长操作应隔离，底层事务可短暂共享库锁。
   * 无法保证时不可提供此能力；需要该能力的操作应明确拒绝。
   */
  withSessionLock?<T>(sessionId: string, operation: () => Promise<T>): Promise<T>;
  /** 新建、续跑与审批恢复共用同一执行租约。读历史前取得，失去租约时通知宿主取消。 */
  reserveCreation?(sessionId: string, onLost?: () => void): Promise<() => void>;
  /** 仅在落盘会变换事件内容时提供，供自动签证核对本轮存储表示。 */
  persistedView?(sessionId: string, events: readonly SessionEvent[]): Promise<readonly SessionEvent[]>;
  readonly name: string;
  /** 后端物理位置（文件目录 / SQLite 库路径）；内存等无落盘后端为 undefined。 */
  readonly location?: string;
  /** The append port supports cold prefixes and rejects concurrent changes atomically. */
  readonly atomicAppend?: boolean | undefined;
  save(sessionId: string, events: readonly SessionEvent[]): Promise<void>;
  load(sessionId: string): Promise<readonly SessionEvent[]>;
  /**
   * 释放后端持有的句柄（可选；SQLite 等有连接的后端必须实现，且**幂等**）。
   *
   * 所有权口径（2026-12-12 CR P1-5）：句柄归**构造它的那一方**。宿主注入的存储端口由宿主
   * 自己决定何时关闭（`AttestKernel` 不代关，避免共享存储被先结束的一方关掉）；内核自己
   * 创建的实例（如子代理工厂重定位出的 SQLite）由内核在运行时 dispose 时关闭。
   * @returns 无返回值。
   */
  close?(): void;
  /**
   * **追加**会话事件（可选通道；未实现即自动回落 {@link save} 全量写）。
   *
   * ## 为什么需要它（G7，2026-10-03 第八轮）
   *
   * 事件溯源架构主张"只追加"，但三个适配器原先都只有全量 `save`：`jsonl` 整文件 tmp+rename、
   * `sqlite` 一个事务里 `DELETE` 全桶 + 逐条 `INSERT`。而 `EventPersister` **每步**都落一次盘
   * ⇒ 单次成本随事件数**线性**增长，长会话累计写入达到 `size_N × 步数 / 2`（看板 §8.3 实测：200 条
   * ≈28 ms/89 KB、3,200 条 ≈41 ms/1.6 MB、12,800 条 ≈139 ms/6.5 MB）。
   *
   * ## 契约（fail-closed，实现方必须遵守）
   *
   * 1. **只追加不覆盖**：只允许把 `events[fromCount..]` 写到既有内容的**后面**，绝不重写前缀；
   * 2. **写入前校验前缀**：调用方声明"后端本应有 `fromCount` 条"。实现**必须**核对这一点
   *    （廉价方式即可：上次成功写的字节数 / `SELECT COUNT(*)`），不符即**抛错**。
   *    绝不允许"尽力追加"：一次错位追加会让历史永久错乱，而存档表面看起来仍然正常。
   * 3. `atomicAppend` 后端发生冲突时保留现有历史，由调用方报告保存失败。
   * @param sessionId 会话标识。
   * @param events 完整事件列表（实现只取 `fromCount` 之后的部分）。
   * @param fromCount 调用方声明的"后端已有条数"。
   * @returns 无返回值；前缀校验失败或写入失败时抛错。
   */
  append?(sessionId: string, events: readonly SessionEvent[], fromCount: number): Promise<void>;

  /**
   * **旁路摘要**（可选通道；应用侧会话列表可读小文件，免整档解析）。
   *
   * 实现方应把摘要写到存档旁的轻量文件（如 `<session>.jsonl.summary.json`），
   * 并带上存档字节数以便读取方校验。旁路是**优化，不是事实源**：写入失败不得抛错、
   * 不得影响主流程；读取方在旁路缺失/过期时必须回落逐行解析。
   * @param sessionId 会话标识。
   * @param events 该会话完整事件列表（用于计算摘要）。
   * @returns 无返回值（失败静默）。
   */
  writeSummary?(sessionId: string, events: readonly SessionEvent[]): Promise<void>;

  /**
   * **列出后端已有的会话 id**（可选通道；工作台重启后恢复历史会话列表）。
   *
   * 2026-11-07 审计 P2：此前发现逻辑写死在组合根里扫 `location` 目录下的 `.jsonl`——
   * 换成 sqlite（location 是文件路径）后 `readdir` 必失败，工作台静默丢光历史。
   * 后端自己最清楚「我有哪些会话」，故把列举能力归还端口。
   * @returns 会话 id（顺序稳定，建议字典序）。
   */
  listSessions?(): Promise<readonly string[]>;
}
