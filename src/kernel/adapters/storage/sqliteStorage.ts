import { SessionFileCodec } from './sessionFileCodec.ts';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { AsyncFileLock, FileSessionLease } from '../../util/api/locks.ts';
import { AsyncOperationQueue } from './asyncOperationQueue.ts';
import { log } from '../../util/api/logging.ts';
import { SessionEventValidator } from './sessionEventValidator.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * SQLite 存储适配器（node:sqlite）：events 表按会话分桶。
 *
 * 与 JSONL 后端的**能力边界**（2026-11-07 审计 P2 如实标注）：
 * - 支持 `save` / `load` / `append` / `listSessions`；
 * - **不提供**附件外置（事件里的 data URI 原样留在 JSON 中，大附件会撑大库）；
 * - **不提供**归档目录迁移（`.jsonl` → 归档目录是 JSONL 后端的文件布局能力）；
 * - 不写旁路摘要（该通道因「只写不读」已整体移除）。
 * 这些差异是后端布局差异，不是能力承诺；需要附件外置/归档请用 `jsonl`。
 */
export class SqliteStorage implements StoragePort {
  private readonly operations = new AsyncOperationQueue();

  public withSessionLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    if (this.location === ':memory:') return this.operations.run(sessionId, operation);
    return AsyncFileLock.run(this.sessionTarget(sessionId), async () => operation());
  }

  private sessionTarget(sessionId: string): string {
    return this.location + '.' + createHash('sha256').update(sessionId).digest('hex');
  }

  /** 跨会话共享的库锁只包裹同步 SQL 访问，不覆盖上层等待的回滚与回执操作。 */
  private async access<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    return this.withSessionLock(sessionId, () => this.location === ':memory:'
      ? operation() : AsyncFileLock.run(this.location, operation));
  }
  public readonly reserveCreation?: NonNullable<StoragePort['reserveCreation']>;
  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'sqlite'）。 */
  public readonly name = 'sqlite';
  public readonly atomicAppend = true;
  /** 底层数据库文件路径（构造时锁定，供诊断与定位）。 */
  public readonly location: string;

  /** 底层数据库连接（events 表已就绪）。 */
  private readonly db: DatabaseSync;
  /** 是否已关闭（`close()` 契约要求幂等）。 */
  private closed = false;

  /**
   * 构造存储适配器：惰性加载 node:sqlite、打开数据库并确保 events 表存在。
   * @param filePath SQLite 数据库文件路径。
   */
  public constructor(filePath: string, mode?: 'managed') {
    const DatabaseSyncImpl = SqliteStorage.loadDatabaseSync();
    this.location = filePath;
    if (filePath !== ':memory:') {
      const lease = new FileSessionLease(id => this.sessionTarget(id));
      this.reserveCreation = lease.reserveCreation.bind(lease);
    }
    this.db = new DatabaseSyncImpl(filePath);
    try {
      if (mode === 'managed') this.checkSchema();
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS events (session_id TEXT, seq INTEGER, data TEXT, PRIMARY KEY (session_id, seq))',
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** 新入口只接管当前会话表。旧宿主自行管理的库仍遵循原构造契约。 */
  private checkSchema(): void {
    const version = this.db.prepare('PRAGMA user_version').get()?.['user_version'];
    const columns = this.db.prepare('PRAGMA table_info(events)').all();
    if (version !== 0 || (columns.length && (
      columns.length !== 3 || columns[0]?.['name'] !== 'session_id' || columns[0]?.['pk'] !== 1 ||
      columns[1]?.['name'] !== 'seq' || columns[1]?.['pk'] !== 2 || columns[2]?.['name'] !== 'data'
    ))) throw new AttestError(ErrorCode.STORAGE_CORRUPT, 'SQLite 会话库版本或表结构不兼容');
  }

  /**
   * 保存会话事件（整会话覆盖写，**单事务**）。
   *
   * 为什么必须在一个事务里（审计 §2.5）：原实现「`DELETE` + 逐条 `INSERT`」每条语句各自自动提交，
   * 于是 ① 每次写入都付一次 fsync（实测 500 事件 8.1 ms）；② 中途失败/进程被杀会留下**半截会话**
   * ——旧快照已删、新快照只写了一半，且无法分辨。改为 `BEGIN … COMMIT` 后两条都解决：
   * 读方只可能看到「旧快照」或「新快照」，且整批写入只提交一次。
   * 失败时**回滚**（fail-closed）：宁可保留旧快照，也不要半截历史。
   * @param sessionId 会话标识（分桶键）。
   * @param events 完整事件列表（先删旧桶再按序号逐条插入，seq 为数组下标）。
   
   * @returns 无返回值。
   */
  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    return this.access(sessionId, () => this.saveCommitted(sessionId, events));
  }

  private async saveCommitted(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    const del = this.db.prepare('DELETE FROM events WHERE session_id = ?');
    const insert = this.db.prepare('INSERT INTO events (session_id, seq, data) VALUES (?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      del.run(sessionId);
      for (let index = 0; index < events.length; index += 1) {
        insert.run(sessionId, index, JSON.stringify(events[index]));
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* 事务可能已被 SQLite 自动回滚 */
      }
      throw error;
    }
  }

  /**
   * 加载会话事件（不存在返回空）。
   *
   * 2026-12-12 CR P1-6：损坏事件**显式失败**（fail-closed）——首个坏行即抛 `STORAGE_CORRUPT`
   * 并保留原存档供恢复，与 JSONL 后端及 `docs/SECURITY.md` §9 同一口径。旧注释声称
   * 「坏行 warn 后跳过、返回幸存事件、不抛」，与实现和 `storageDurability` 判据相反。
   * @param sessionId 会话标识。
   * @returns 按 seq 升序的事件列表。
   * @throws AttestError 存档含损坏事件或序号不连续时（`STORAGE_CORRUPT`）。
   */
  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.access(sessionId, async () => this.loadCommitted(sessionId));
  }

  private loadCommitted(sessionId: string): readonly SessionEvent[] {
    const rows = this.db
      .prepare('SELECT seq, data FROM events WHERE session_id = ? ORDER BY seq')
      .all(sessionId) as { seq: number; data: string }[];
    const events: SessionEvent[] = [];
    for (const row of rows) {
      try {
        const event: unknown = JSON.parse(row.data);
        if (!SessionEventValidator.isEvent(event)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的会话事件');
        events.push(event);
      } catch (error) {
        log.warn('storage.sqlite.bad_row', {
          sessionId,
          seq: row.seq,
          error: String(error),
        });
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, 'SQLite 会话存档包含损坏事件', { cause: error });
      }
    }
    SessionEventValidator.assertSequence(events);
    return events;
  }

  /**
   * **追加**会话事件（G7：不再 `DELETE` 全桶 + 逐条重插）。
   *
   * 前缀校验用 `SELECT COUNT(*)`（O(1) 级：SQLite 走主键索引计数），与本适配器的写入语义同源。
   * 校验不符即抛错，由 `EventPersister` 回退全量 `save`——**宁抛勿猜**：错位追加会让历史永久错乱，
   * 而 `load` 照常返回一堆事件，表面看不出问题。
   * @param sessionId 会话标识（分桶键）。
   * @param events 完整事件列表（只插入 `fromCount` 之后的部分）。
   * @param fromCount 调用方声明的"后端已有条数"。
   * @returns 无返回值；校验失败或写入失败时抛错（事务回滚）。
   */
  public async append(
    sessionId: string,
    events: readonly SessionEvent[],
    fromCount: number,
  ): Promise<void> {
    return this.access(sessionId, () => this.appendCommitted(sessionId, events, fromCount));
  }

  private async appendCommitted(
    sessionId: string, events: readonly SessionEvent[], fromCount: number,
  ): Promise<void> {
    // Hold the write reservation while checking and inserting the expected prefix.
    const insert = this.db.prepare(
      'INSERT INTO events (session_id, seq, data) VALUES (?, ?, ?)',
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.assertPrefix(sessionId, events, fromCount);
      const lines = SessionEventValidator.encodeAppend(events.slice(0, fromCount), events.slice(fromCount));
      for (const [offset, line] of lines.entries()) {
        insert.run(sessionId, fromCount + offset, line);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* 事务可能已被 SQLite 自动回滚 */
      }
      throw error;
    }
  }

  private assertPrefix(sessionId: string, events: readonly SessionEvent[], fromCount: number): void {
    const existing = this.db.prepare('SELECT COUNT(*) AS n FROM events WHERE session_id = ?')
      .get(sessionId) as { n: number } | undefined;
    // COUNT(*) 恒返回一行；`existing?.n ?? 0` 的兜底只为类型收口（无法构造查询失败继续执行的路径）。
    /* v8 ignore next 2 */
    if ((existing?.n ?? 0) !== fromCount || events.length < fromCount) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `sqlite 追加前缀不符（库内=${existing?.n ?? 0}，声明=${fromCount}）`);
    }
    if (fromCount === 0) return;
    if (SessionEventValidator.prefixRelation(events, this.loadCommitted(sessionId)) !== 'prefix') {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 'sqlite 追加前缀的链尾与会话历史不符');
    }
  }

  /**
   * 关闭数据库（**幂等**：契约要求重复调用不抛错）。
   * @returns 无返回值。
   */
  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  /**
   * 列出库内出现过的会话 id（字典序）。
   * @returns 会话 id 列表。
   */
  public async listSessions(): Promise<readonly string[]> {
    const rows = this.db
      .prepare('SELECT DISTINCT session_id AS id FROM events ORDER BY session_id')
      .all() as { id: string }[];
    return rows.map((row) => row.id).filter(SessionFileCodec.visible);
  }
  /**
   * 惰性加载 node:sqlite（引擎要求 Node ≥ 22.14，但**模块可用性仍按运行期判定**）：
   * 顶层静态 import 会在不支持该内置模块的环境里炸掉整个模块加载链
   * （ERR_UNKNOWN_BUILTIN_MODULE），连「根本不用 sqlite」的入口都无法启动。
   * @returns node:sqlite 的 DatabaseSync 类；模块不可用时抛出带修复建议的错误。
   */
  private static loadDatabaseSync(): typeof DatabaseSync {
    try {
      // CJS require 返回模块命名空间对象（{ DatabaseSync }），不是类本身——
      // 直接 new 模块对象会炸「not a constructor」（2026-09-09 实测修复）。
      const mod = createRequire(import.meta.url)('node:sqlite') as {
        DatabaseSync: typeof DatabaseSync;
      };
      if (typeof mod?.DatabaseSync !== 'function') {
        throw new AttestError(ErrorCode.NOT_SUPPORTED, `node:sqlite 未导出 DatabaseSync`);
      }
      return mod.DatabaseSync;
    } catch {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, 
        `SqliteStorage 需要 node:sqlite 内置模块（Node 22+）。` +
          `当前 Node 版本不可用；请改用 --storage jsonl 或升级 Node。`,
      );
    }
  }
}
