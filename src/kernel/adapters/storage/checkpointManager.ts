import { CheckpointCatalog } from './checkpointCatalog.ts';
import { CheckpointFileOwnership } from './checkpointFileOwnership.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { Jcs } from '../../../foundation/jcs.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { join, resolve, sep } from 'node:path';
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { CheckpointManagerPort } from '../../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { CheckpointMeta } from '../../../contracts/ports/runtime/checkpointManager/checkpointMeta.ts';
import type { CheckpointPreview } from '../../../contracts/ports/runtime/checkpointManager/checkpointPreview.ts';
import type { FileRestoreConfirmation } from '../../../contracts/ports/runtime/checkpointManager/fileRestoreConfirmation.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { LiveSessionRewindPort } from '../../../contracts/ports/runtime/liveSessionRewindPort.ts';
import type { WorkspaceSnapshotPort } from '../../../contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { log } from '../../util/api/logging.ts';
import type { CheckpointOptions } from "./checkpointManager/checkpointOptions.ts";
import { CheckpointRollbackJournal } from './checkpointRollbackJournal.ts';
import { SessionEventValidator } from './sessionEventValidator.ts';
import { sharedRewindRegistryFactory } from '../../core/api/rewind.ts';
import type { LiveSessionRewindRegistry } from '../../core/api/rewind.ts';
import { conditionalFileSet } from '../../util/api/fileAccess.ts';
import { snapshotFileIo } from './snapshotFileIo.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { CheckpointOptions } from "./checkpointManager/checkpointOptions.ts";
export type { CheckpointMeta } from "../../../contracts/ports/runtime/checkpointManager/checkpointMeta.ts";

/**
 * 标签/会话 id 白名单（**fail-closed**）：只允许字母数字与 `_`/`-`，长度 1–64。
 *
 * 为什么必须校验（2026-09-22 修，审计 P2）：`fileSnapshotPath` 用
 * `join(base, sessionId, `${label}.files.json`)` 直接拼路径，而 `label` 来自**模型可控的工具参数**
 * ⇒ `checkpoint{label:"../../../../x/y"}` 可把「含工作区文件内容的快照 JSON」写到工作区外任意可写路径，
 * `rollback` 取路径同源，配合快照还原构成越界读写。白名单 `..`、`/`、`\` 一律被拒。
 */
const SAFE_CHECKPOINT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 会话检查点管理器：把当前事件日志快照，之后可回滚（Escape 式安全网）。
 *
 * StoragePort 仅暴露 `save(sessionId, events)` / `load(sessionId)`，且按 sessionId 寻址，
 * 因此这里用合成 key 把检查点事件与索引分别存为独立"会话"，从而不污染主会话日志。
 *
 * 若注入 `snapshotter` + `workspaceRoot`，则额外捕获工作区文件快照，回滚时**同时回滚对话与代码**
 * （对话 + 代码双回滚），而非仅回滚事件流。
 */
export class CheckpointManager implements CheckpointManagerPort {
  private static readonly DIGEST = Shape.optional(Shape.matching(/^v1:[a-f0-9]{64}$/u));
  private static readonly META = Shape.objectOf({
    label: Shape.matching(SAFE_CHECKPOINT_ID), alternate: Shape.optional(Shape.literal(true)), ts: Shape.isString, eventCount: Shape.isNonNegativeInt,
    hasFileSnapshot: Shape.isBoolean, eventDigest: CheckpointManager.DIGEST, fileDigest: CheckpointManager.DIGEST,
  });
  /** 每会话默认保留 20 个文件快照。 */
  public static readonly DEFAULT_MAX_FILE_SNAPSHOTS = 20;

  /** 每会话默认文件快照总预算：256 MiB。 */
  public static readonly DEFAULT_MAX_FILE_SNAPSHOT_BYTES = 256 * 1024 * 1024;

  /** 工作区快照端口（可选）：具备时检查点附带文件级快照，支持代码回滚。 */
  private readonly snapshotter?: WorkspaceSnapshotPort | undefined;
  /** 工作区根：文件快照的捕获与还原范围。 */
  private readonly workspaceRoot?: string | undefined;
  /** 文件与恢复日志共用存档命名空间；无持久位置的存储使用实例身份。 */
  private readonly stateDir: string;
  private readonly legacyDir: string;
  /** 恢复日志与检查点共用文件目录，创建和迁移都必须拒绝该名称及其大小写变体。 */
  public static readonly RECOVERY_JOURNAL_LABEL = 'rollback-recovery';
  /** 每会话文件快照保留个数（≥1）。 */
  private readonly maxFileSnapshots: number;
  /** 每会话文件快照总字节上限（≥1）。 */
  private readonly maxFileSnapshotBytes: number;
  private readonly rewind: LiveSessionRewindPort;
  private readonly registry: LiveSessionRewindRegistry;
  private readonly now: () => string;
  private readonly changes: CheckpointOptions['changes'];
  private readonly filesChanged: CheckpointOptions['filesChanged'];
  private readonly historyChanged: CheckpointOptions['historyChanged'];
  private readonly assertHistory: CheckpointOptions['assertHistory'];

  public constructor(
    /** 存储端口：检查点事件与索引都以合成 key 借其 events 通道落盘。 */
    private readonly storage: StoragePort,
    /** 可选配置：文件快照端口、工作区根与落盘目录。 */
    options: CheckpointOptions = {},
  ) {
    this.snapshotter = options.snapshotter;
    this.now = options.now ?? (() => new Date().toISOString());
    this.changes = options.changes;
    this.filesChanged = options.filesChanged;
    this.historyChanged = options.historyChanged;
    this.assertHistory = options.assertHistory;
    this.workspaceRoot = options.workspaceRoot;
    this.registry = (options.registryFactory ?? sharedRewindRegistryFactory).forScope(storage, log);
    const location = storage?.location;
    const scope = location && location !== ':memory:'
      ? createHash('sha256').update(resolve(location)).digest('hex') : this.registry.volatileScope;
    this.legacyDir = options.stateDir ?? join(options.workspaceRoot ?? process.cwd(), '.attestkern-checkpoints');
    this.stateDir = options.stateDir ?? join(this.legacyDir, scope);
    this.maxFileSnapshots = CheckpointManager.positiveOr(
      options.maxFileSnapshots,
      CheckpointManager.DEFAULT_MAX_FILE_SNAPSHOTS,
    );
    this.maxFileSnapshotBytes = CheckpointManager.positiveOr(
      options.maxFileSnapshotBytes,
      CheckpointManager.DEFAULT_MAX_FILE_SNAPSHOT_BYTES,
    );
    this.rewind = options.rewind ?? this.registry;
  }

  /**
   * 文件快照落盘路径（含**越界断言**）。
   * @param sessionId 检查点所属会话 ID（白名单校验）。
   * @param label 检查点标签（白名单校验）。
   * @returns `<stateDir>/<sessionId>/<label>.files.json` 形式的绝对路径。
   * @throws Error 标识非法或结果路径逃出 stateDir 时抛出（fail-closed）
   */
  private fileSnapshotPath(sessionId: string, label: string, dir = this.stateDir, alternate = false): string {
    CheckpointManager.assertSafeCheckpointId(sessionId, 'sessionId');
    CheckpointManager.assertSafeCheckpointId(label, 'label');
    const base = resolve(dir);
    const target = resolve(join(base, sessionId, `${label}${alternate ? '.next' : ''}.files.json`));
    // 双保险：即便白名单未来被放宽，也断言最终路径仍在 base 之内（防「词法在内、真实在外」）。
    if (target !== base && !target.startsWith(base + sep)) {
      throw new AttestError(ErrorCode.PATH_OUTSIDE_WORKSPACE, `检查点路径越界：${String(target)}`);
    }
    return target;
  }

  /**
   * 每会话允许的**不同 label** 检查点上限（2026-11-10 内存审计）。
   *
   * 每个新 label 都在 storage 里写一份**完整事件数组**（合成键 `checkpoint:<sid>:<label>`），
   * 而 label 由模型提供（语法白名单只限长度、不限个数）⇒ 一个回合一串新 label 就是 N 份
   * 事件载荷常驻 + 随会话变长二次增长。`StoragePort` 没有 delete 通道，载荷无法回收，
   * 故在入口 fail-closed：超过上限必须复用已有 label（同 label 语义本就是覆盖）。
   */
  public static readonly MAX_LABELS_PER_SESSION = 50;

  /**
   * 为当前 session 打快照；返回 meta。已存在同 label 则覆盖。
   * @param sessionId 要打快照的会话 ID。
   * @param label 检查点标签（同 label 覆盖旧快照）。
   * @returns 本检查点的元信息（标签、时间、事件数、是否含文件快照）。
   * @throws Error label 数量已达上限且不是复用既有 label 时。
   */
  public async snapshot(sessionId: string, label: string): Promise<CheckpointMeta> {
    // 入口即校验（fail-closed）：不能只在 `fileSnapshotPath` 里校验——那条路径仅在注入了
    // workspaceSnapshot 时才走到，纯事件检查点会**跳过校验**（2026-09-22 由回归测试暴露）。
    // 非法标识还会被写进 storage 的合成 key（`checkpoint:<sid>:<label>`），故此处必须拦。
    CheckpointManager.assertSafeCheckpointId(sessionId, 'sessionId');
    CheckpointManager.assertSafeCheckpointId(label, 'label');
    // 保留名 fail-closed（R4/p12-2）：恢复日志就住在 `<label>.files.json` 命名空间里，
    // 允许用同名 label 打点 = 允许覆盖未完成回滚的现场（崩溃后恢复永久不可能）。
    if (label.toLowerCase() === CheckpointManager.RECOVERY_JOURNAL_LABEL) {
      throw new AttestError(
        ErrorCode.INVALID_ARGUMENT,
        `检查点 label "${CheckpointManager.RECOVERY_JOURNAL_LABEL}" 是崩溃恢复日志的保留名（[checkpoint.label.reserved]）：请换一个 label——该名被占用会覆盖未完成回滚的恢复影像`,
      );
    }
    const write = () => this.publishSnapshot(sessionId, label);
    return this.storage.withSessionLock
      ? this.storage.withSessionLock(CheckpointCatalog.indexKey(sessionId), write) : write();
  }

  private async publishSnapshot(sessionId: string, label: string): Promise<CheckpointMeta> {
    const currentIndex = await this.loadIndex(sessionId, true);
    // 快照先于事件写入。必须在捕获前排除大小写别名，否则后端报冲突时旧文件已被覆盖。
    const folded = label.toLowerCase();
    if (currentIndex.some(item => item.label !== label && item.label.toLowerCase() === folded)) {
      throw new AttestError(ErrorCode.CONFLICT, '检查点标签与已有标签仅大小写不同，请复用原名或更换标签');
    }
    if (
      currentIndex.length >= CheckpointManager.MAX_LABELS_PER_SESSION &&
      !currentIndex.some((entry) => entry.label === label)
    ) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
        `本会话检查点数量已达上限 ${String(CheckpointManager.MAX_LABELS_PER_SESSION)}（每个新 label 都会存一份完整事件载荷）；请复用已有 label 或在新的会话里打点。`,
      );
    }
    // 有在跑会话的内存事件源就用它（权威）；否则回落到磁盘快照（跨进程/未开回合的形态）。
    const live = this.registry.sourceOf(sessionId);
    const events = live === undefined ? await this.storage.load(sessionId) : [...live()];
    const previous = currentIndex.find(item => item.label === label);
    // 只含事件的滚动快照可复用同一键。旧索引凭条数与摘要读取已发布的前缀。
    const rolling = previous && !previous.hasFileSnapshot && !this.snapshotter && previous.eventCount <= events.length
      && previous.eventDigest === CheckpointCatalog.digest(CheckpointCatalog.checkpointKey(sessionId, label),
        events.slice(0, previous.eventCount));
    const alternate = !!previous && !previous.alternate && !rolling;
    const key = CheckpointCatalog.checkpointKey(sessionId, label, alternate);
    const stored = await this.storage.persistedView?.(key, events) ?? events;
    const fileDigest = await this.snapshotFiles(sessionId, label, alternate);
    if (previous?.hasFileSnapshot && !fileDigest) {
      throw new AttestError(ErrorCode.CONFLICT, '新文件快照不可用，保留原检查点');
    }
    const meta: CheckpointMeta = {
      label, ...(alternate && { alternate: true as const }),
      ts: this.now(),
      eventCount: events.length,
      eventDigest: CheckpointCatalog.digest(key, stored),
      hasFileSnapshot: fileDigest !== undefined,
      ...(fileDigest === undefined ? {} : { fileDigest }),
    };
    await this.storage.save(key, stored);
    // 索引的数组顺序即发布顺序，同名替换移到末尾。系统时间可能重复或回拨。
    const next = currentIndex.filter((m) => m.label !== label).concat(meta);
    const kept = meta.hasFileSnapshot ? await this.pruneFileSnapshots(sessionId, next) : next;
    await this.saveIndex(sessionId, kept);
    for (const item of currentIndex) {
      if (!item.hasFileSnapshot || kept.includes(item)) continue;
      try {
        const path = this.fileSnapshotPath(sessionId, item.label, this.stateDir, item.alternate);
        snapshotFileIo.assertLocation(path);
        await rm(path, { force: true });
      } catch (error) {
        log.warn('checkpoint.prune.file_failed', { sessionId, label: item.label, error: ErrorMessage.of(error) });
      }
    }
    return meta;
  }

  /**
   * 登记在跑会话的内存事件源（同一存储的工具和会话共享）。
   *
   * @param sessionId 会话 id。
   * @param source 返回当前内存事件流的函数。
   * @returns 无返回值。
   */
  public registerLiveEvents(sessionId: string, source: () => readonly SessionEvent[], turnId?: () => string): void {
    this.registry.attach(sessionId, { source, owner: this, boundary: () => {
      const changes = this.changes?.(sessionId);
      return turnId && changes?.length ? { turnId: turnId(), changes } : undefined;
    } });
  }

  /**
   * 注销在跑会话的内存事件源（仅当登记项仍属于本实例时删除）。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public unregisterLiveEvents(sessionId: string): void {
    this.registry.detach(sessionId, this);
  }

  /**
   * 按「每会话文件快照个数 + 总字节」淘汰最旧的文件快照。
   *
   * 只有新文件快照落盘后才计算淘汰范围。纯事件记录受会话标签总数限制，不消耗文件名额。
   * 先提交保留项的索引，再删除淘汰的文件。存储端口没有删除通道，事件载荷仍保留。
   * @param sessionId 会话 ID。
   * @param meta 待写入的完整索引。
   * @returns 保持原发布顺序的索引。
   */
  private async pruneFileSnapshots(
    sessionId: string,
    meta: readonly CheckpointMeta[],
  ): Promise<CheckpointMeta[]> {
    const files = meta.filter(item => item.hasFileSnapshot);
    const sizes: number[] = [];
    let total = 0;
    for (const item of files) {
      const size = await stat(this.fileSnapshotPath(sessionId, item.label, this.stateDir, item.alternate))
        .then(info => info.size, () => 0);
      sizes.push(size);
      total += size;
    }
    let first = 0;
    while (files.length - first > 1 &&
        (files.length - first > this.maxFileSnapshots || total > this.maxFileSnapshotBytes)) {
      total -= sizes[first++]!;
    }
    const removed = new Set(files.slice(0, first));
    return meta.filter(item => !removed.has(item));
  }

  /**
   * 捕获并落盘工作区文件快照；无 snapshotter/workspaceRoot 时仅保存事件。
   * @param sessionId 检查点所属会话 ID（决定落盘子目录）。
   * @param label 检查点标签（决定落盘文件名）。
   * @returns 已保存文件的摘要。捕获失败时仅保留事件。
   */
  private async snapshotFiles(sessionId: string, label: string, alternate: boolean): Promise<string | undefined> {
    if (this.snapshotter === undefined || this.workspaceRoot === undefined) return undefined;
    try {
      const turnBoundary = this.registry.boundaryOf(sessionId);
      const captured = await this.snapshotter.capture(this.workspaceRoot, 'checkpoint');
      const snapshot = turnBoundary ? { ...captured, turnBoundary } : captured;
      await snapshotFileIo.writeSnapshotFile(this.fileSnapshotPath(sessionId, label, this.stateDir, alternate), snapshot);
      return CheckpointCatalog.digest(CheckpointCatalog.checkpointKey(sessionId, label, alternate), snapshot);
    } catch (error) {
      // 文件快照失败时降级为纯事件检查点，但显式标记无文件快照（不谎称已捕获）。
      log.warn('checkpoint.file_snapshot.failed', {
        sessionId,
        label,
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
  }

  /**
   * 列出该 session 的全部检查点（按 ts 升序）。
   * @param sessionId 目标会话 ID。
   * @returns 检查点 meta 数组（时间升序，供 UI 展示选择）。
   */
  public async list(sessionId: string): Promise<CheckpointMeta[]> {
    const index = await this.loadIndex(sessionId);
    return [...index].sort(CheckpointCatalog.compareTimestampAsc);
  }

  /** 迁移和回滚共用同一份会话、标签、数量及内容校验。 */
  private async readCheckpoint(sessionId: string, label?: string, strict = false): Promise<{
    index: CheckpointMeta[]; target: CheckpointMeta; key: string; events: readonly SessionEvent[]; binding: string;
  }> {
    CheckpointManager.assertSafeCheckpointId(sessionId, 'sessionId');
    if (label !== undefined) CheckpointManager.assertSafeCheckpointId(label, 'label');
    const index = await this.loadIndex(sessionId, strict);
    if (!index.length) throw new AttestError(ErrorCode.NOT_FOUND, '无可用检查点');
    const target = label === undefined
      ? index.at(-1)
      : index.find((m) => m.label === label);
    if (!target) throw new AttestError(ErrorCode.NOT_FOUND, `无可用检查点: ${String(label)}`);
    const key = CheckpointCatalog.checkpointKey(sessionId, target.label, target.alternate);
    const payload = await this.storage.load(key);
    const events = !target.hasFileSnapshot && target.eventDigest && payload.length > target.eventCount
      ? payload.slice(0, target.eventCount) : payload;
    // 后端缺键可返回空数组，只有索引也声明零事件才是合法的纯文件检查点。
    if (events.length !== target.eventCount) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT,
        `检查点载荷缺失或损坏: ${String(target.label)}（索引记录 ${String(target.eventCount)} 条事件，` +
          `实际载得 ${String(events.length)} 条，拒绝用残缺快照覆盖主会话）`,
      );
    }
    if (events.some((event) => event.sessionId !== sessionId) ||
        (target.eventDigest !== undefined && target.eventDigest !== CheckpointCatalog.digest(key, events))) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '检查点事件与会话或标签不匹配');
    }
    const binding = JSON.stringify([this.stateDir, key, target.ts, target.eventDigest, target.fileDigest]);
    return { index, target, key, events, binding };
  }

  /** 省略 approved 只预览。宿主独立确认旧档归属后传回预览，迁移不覆盖主历史或删除原文件。 */
  public async migrateLegacy(sessionId: string, label: string, approved?: CheckpointMeta): Promise<CheckpointMeta> {
    const path = this.fileSnapshotPath(sessionId, label);
    if (label.toLowerCase() === CheckpointManager.RECOVERY_JOURNAL_LABEL) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '恢复日志不能作为检查点迁移');
    }
    return this.registry.exclusive(this.storage, sessionId, async (guard) => {
      const migrate = async (): Promise<CheckpointMeta> => {
        const { index, target, key, events } = await this.readCheckpoint(sessionId, label, true);
        const pending = [this.legacyDir, this.stateDir].some((dir) =>
          existsSync(this.fileSnapshotPath(sessionId, CheckpointManager.RECOVERY_JOURNAL_LABEL, dir)));
        if (target.eventDigest || pending || this.registry.sourceOf(sessionId)) {
          throw new AttestError(ErrorCode.CONFLICT, '仅允许迁移没有待恢复日志的旧检查点');
        }
        const files = target.hasFileSnapshot
          ? await snapshotFileIo.readSnapshotFile(this.fileSnapshotPath(sessionId, label, this.legacyDir)) : undefined;
        if (files && (!this.workspaceRoot || resolve(files.root) !== resolve(this.workspaceRoot))) {
          throw new AttestError(ErrorCode.CONFLICT, '旧快照所属工作区不匹配');
        }
        const preview = { ...target, eventDigest: CheckpointCatalog.digest(key, events),
          ...(files ? { fileDigest: CheckpointCatalog.digest(key, files) } : {}) };
        if (approved === undefined) return preview;
        if (!CheckpointManager.META(approved) || Jcs.serialize(approved) !== Jcs.serialize(preview)) {
          throw new AttestError(ErrorCode.CONFLICT, '旧检查点与已核对的摘要不符');
        }
        guard();
        if (files && existsSync(path)) {
          if (CheckpointCatalog.digest(key, await snapshotFileIo.readSnapshotFile(path)) !== preview.fileDigest) {
            throw new AttestError(ErrorCode.CONFLICT, '目标目录已有其他快照');
          }
        } else if (files) await snapshotFileIo.writeSnapshotFile(path, files);
        guard();
        await this.saveIndex(sessionId, index.map((m) => m === target ? preview : m));
        return preview;
      };
      return this.storage.withSessionLock ? this.storage.withSessionLock(CheckpointCatalog.indexKey(sessionId), migrate) : migrate();
    });
  }

  /** 不自动恢复日志或写入任何文件，返回预览时刻的范围和差异。 */
  public async preview(sessionId: string, label?: string): Promise<CheckpointPreview> {
    return this.inspect(sessionId, label);
  }

  /** 预览只恢复所选文件，未选中的冲突不会扩大本次授权。 */
  public async previewFiles(sessionId: string, label: string, paths: readonly string[]): Promise<CheckpointPreview> {
    if (!Array.isArray(paths)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '缺少文件选择');
    return this.inspect(sessionId, label, [...paths]);
  }

  public pendingRecovery(sessionId: string): boolean {
    return [this.legacyDir, this.stateDir].some(dir =>
      existsSync(this.fileSnapshotPath(sessionId, CheckpointManager.RECOVERY_JOURNAL_LABEL, dir)));
  }

  private async inspect(sessionId: string, label?: string, paths?: readonly string[]): Promise<CheckpointPreview> {
    const mode = paths === undefined ? 'rollback' : 'files';
    this.registry.consumeRollbackPreview(sessionId, '');
    const { target, key, events, binding } = await this.readCheckpoint(sessionId, label, true);
    this.assertHistory?.(events);
    const full = await this.checkedFiles(sessionId, target, key);
    const files = paths ? CheckpointFileOwnership.select(full, paths) : full;
    const observed = files && this.snapshotter?.preview && this.workspaceRoot
      ? await conditionalFileSet.capture(this.workspaceRoot, files).catch(() => undefined)
      : undefined;
    const actions = files && this.snapshotter?.preview && this.workspaceRoot
      ? await this.snapshotter.preview(this.workspaceRoot, files) : undefined;

    const persisted = await this.storage.load(sessionId);
    const live = this.registry.sourceOf(sessionId)?.();
    const history = SessionEventValidator.prefixRelation(persisted, events, live);
    const head = live ?? persisted;
    this.assertHistory?.(head);
    const ownership = full && CheckpointFileOwnership.inspect(full, head.slice(events.length));
    const entries = actions && files && ownership ? CheckpointFileOwnership.assess(
      actions, { target: files, observed: observed?.files }, paths ? { ...ownership, gaps: [] } : ownership,
    ) : undefined;
    let previewId: string | undefined;
    const pendingRecovery = this.pendingRecovery(sessionId);
    const restorable = observed && files && entries && !ownership?.unknown &&
        entries.length === files.entries.length && entries.every((entry, index) =>
          entry.path === files.entries[index]?.relPath && entry.action !== 'conflict' &&
          entry.action !== 'skipped' && !files.entries[index]?.skipped);
    if (history === 'prefix' && !pendingRecovery && (restorable || !target.hasFileSnapshot)) {
      previewId = randomUUID();
      const scope = CheckpointCatalog.scope(binding, head, { previewId, paths: paths && files?.entries.map(entry => entry.relPath) });
      this.registry.rememberRollbackPreview(sessionId, scope, observed?.proof ?? 'events-only');
    }
    const selected = new Set(paths);
    return {
      sessionId, mode,
      ...(paths && full && { ignored: [
        ...full.entries.filter(entry => !selected.has(entry.relPath)).map(entry => entry.relPath), ...(ownership?.gaps ?? []),
      ] }),
      label: target.label, targetEventCount: target.eventCount, currentEventCount: (live ?? persisted).length,
      history, pendingRecovery, ...(previewId && { previewId }),
      coverage: !target.hasFileSnapshot ? 'events-only' : entries && !ownership?.unknown ? 'partial' : 'unavailable',
      entries: entries ?? [], automaticRestore: false,
    };
  }

  /** 单会话执行租约阻止在途工具或 write-behind 与仅文件事务交错。 */
  public async restoreFiles(sessionId: string, label: string, confirmation: FileRestoreConfirmation): Promise<CheckpointMeta> {
    CheckpointManager.assertSafeCheckpointId(sessionId, 'sessionId');
    const { previewId, paths } = structuredClone(confirmation);
    return this.registry.exclusive(this.storage, sessionId, async guard => {
      if (this.registry.sourceOf(sessionId) || this.pendingRecovery(sessionId)) {
        throw new AttestError(ErrorCode.CONFLICT, '请先结束当前回合或完成中断的恢复');
      }
      const { target, key, events, binding } = await this.readCheckpoint(sessionId, label, true);
      this.assertHistory?.(events);
      const files = CheckpointFileOwnership.select(await this.checkedFiles(sessionId, target, key), paths);
      const head = await this.storage.load(sessionId);
      this.assertHistory?.(head);
      const scope = CheckpointCatalog.scope(binding, head, { previewId, paths: files.entries.map(entry => entry.relPath) });
      const preview = this.registry.consumeRollbackPreview(sessionId, scope);
      if (!preview || !this.snapshotter?.preview || !target.fileDigest) {
        throw new AttestError(ErrorCode.CONFLICT, '文件恢复确认缺失或已失效，请重新预览');
      }
      await this.rollbackJournal(sessionId).restoreFiles(sessionId, persisted => {
        guard();
        this.assertHistory?.(persisted);
        if (this.registry.sourceOf(sessionId) || persisted.length !== head.length ||
            SessionEventValidator.prefixRelation(persisted, head) !== 'prefix' ||
            SessionEventValidator.prefixRelation(persisted, events) !== 'prefix') {
          throw new AttestError(ErrorCode.CONFLICT, '会话在确认预览后变化');
        }
      }, { files, label, preview, timestamp: this.now() });
      return target;
    });
  }

  private async checkedFiles(sessionId: string, target: CheckpointMeta, key: string) {
    if (target.hasFileSnapshot && this.snapshotter && !target.fileDigest) {
      throw new AttestError(ErrorCode.CONFLICT, '旧文件快照归属未确认，请核对后重新打点');
    }
    const files = target.hasFileSnapshot && this.snapshotter !== undefined
      ? await snapshotFileIo.readSnapshotFile(this.fileSnapshotPath(sessionId, target.label, this.stateDir, target.alternate))
      : undefined;
    if (files && CheckpointCatalog.digest(key, files) !== target.fileDigest) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '检查点文件与会话或标签不匹配');
    }
    if (files && (!this.workspaceRoot || resolve(files.root) !== resolve(this.workspaceRoot))) {
      throw new AttestError(ErrorCode.CONFLICT, '检查点所属工作区不匹配');
    }
    return files && this.snapshotter?.restoreTargets && this.workspaceRoot
      ? this.snapshotter.restoreTargets(this.workspaceRoot, files) : files;
  }

  public async rollback(sessionId: string, label?: string, previewId?: string): Promise<CheckpointMeta> {
    CheckpointManager.assertSafeCheckpointId(sessionId, 'sessionId');
    const commit = async (guard?: () => void): Promise<CheckpointMeta> => {
      if (this.pendingRecovery(sessionId)) throw new AttestError(ErrorCode.CONFLICT, '请先完成中断的恢复');
      const { target, key, events, binding } = await this.readCheckpoint(sessionId, label);
      this.assertHistory?.(events);
      if (target.hasFileSnapshot && !this.snapshotter) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, '当前适配器无法还原检查点文件');
      }
      const files = await this.checkedFiles(sessionId, target, key);
      // 2026-12-12 CR5：回卷只能**向后截断**。目标检查点晚于当前历史时（先 checkpoint{a}（早）、
      // 再 checkpoint{b}（晚），回滚到 a 之后又去回滚 b），旧实现会先把工作区文件与存档「前进」到
      // b，再由 `rewind` 抛「事件日志回卷长度非法」⇒ 磁盘/工作区已是 b、内存停在 a 之后，
      // 而回滚日志已被删除，无补偿手段。判定放在提交之前：一个字节都不写。
      const head = this.registry.sourceOf(sessionId)?.() ?? await this.storage.load(sessionId);
      this.assertHistory?.(head);
      const scope = CheckpointCatalog.scope(binding, head, { previewId: previewId ?? '' });
      const preview = this.registry.consumeRollbackPreview(sessionId, scope);
      if (previewId !== undefined && !preview) throw new AttestError(ErrorCode.CONFLICT, '回滚确认缺失或已失效，请重新预览');
      await this.rollbackJournal(sessionId).apply(sessionId, persisted => {
        guard?.();
        const live = this.registry.sourceOf(sessionId)?.();
        if (guard && live) throw new AttestError(ErrorCode.SESSION_BUSY, '同名会话正在执行');
        this.assertHistory?.(live ?? persisted);
        const history = SessionEventValidator.prefixRelation(persisted, events, live);
        if (history === 'ahead') {
          throw new AttestError(
            ErrorCode.INVALID_ARGUMENT,
            `检查点 ${String(target.label)} 晚于当前历史（${String(events.length)} > ${String((live ?? persisted).length)} 条事件）：` +
              `回滚只能回到更早的点，未做任何改动`,
          );
        }
        if (history === 'diverged') throw new AttestError(ErrorCode.CONFLICT, '检查点与当前历史分支不一致');
        const ownership = files && CheckpointFileOwnership.inspect(files, (live ?? persisted).slice(events.length));
        if (ownership?.unknown) throw new AttestError(ErrorCode.CONFLICT, '无法确认回合写入范围，未回退会话');
        if (ownership?.gaps.length) {
          throw new AttestError(ErrorCode.CONFLICT, '本次写入包含快照范围外的文件，未回退会话');
        }
        if ((previewId !== undefined || (files && this.snapshotter?.preview)) &&
            scope !== CheckpointCatalog.scope(binding, live ?? persisted, { previewId: previewId ?? '' })) {
          throw new AttestError(ErrorCode.CONFLICT, '会话在确认预览后变化');
        }
        return events;
      }, files, preview);
      // 提交日志只在活动会话回卷成功后清理，异常由 recover 接续。
      return { ...target, restored: files ? 'events-and-files' : 'events-only' };
    };
    // 工具在当前回合的租约内同步回卷。宿主凭预览确认独立申请租约。
    return previewId === undefined ? commit() : this.registry.exclusive(this.storage, sessionId, commit);
  }

  /**
   * 还原文件快照（失败抛错，不掩盖代码回滚失败）。
   * @param sessionId 检查点所属会话 ID（定位快照文件）。
   * @param label 检查点标签（定位快照文件）。
   
   * @returns 无返回值。
   */
  public async recover(sessionId: string): Promise<void> {
    CheckpointManager.assertSafeCheckpointId(sessionId, 'sessionId');
    await this.rollbackJournal(sessionId).recover(sessionId);
  }

  private rollbackJournal(sessionId: string): CheckpointRollbackJournal {
    return new CheckpointRollbackJournal(
      this.fileSnapshotPath(sessionId, CheckpointManager.RECOVERY_JOURNAL_LABEL), this.storage, this.snapshotter, this.workspaceRoot,
      undefined, this.rewind, this.filesChanged, this.historyChanged, this.assertHistory,
    );
  }

  /**
   * 读取索引（无则返回空数组）。
   * @param sessionId 目标会话 ID。
   * @returns 该会话全部检查点 meta（StoragePort 无 list，故以索引数组自管）。
   */
  private async loadIndex(sessionId: string, strict = false): Promise<CheckpointMeta[]> {
    const raw = await this.storage.load(CheckpointCatalog.indexKey(sessionId));
    const index = raw.filter((e) => e.sessionId === sessionId && e.type === 'system')
      .map((e) => e.payload)
      .filter((p): p is CheckpointMeta => CheckpointManager.META(p) &&
        (p.fileDigest === undefined || (p.hasFileSnapshot && p.eventDigest !== undefined)));
    if (strict && new Set(index.map((m) => m.label)).size !== raw.length) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '检查点索引损坏或标签重复');
    }
    return index;
  }

  /** 用系统事件全量保存索引，业务会话与检查点各自独立寻址。 */
  private async saveIndex(sessionId: string, meta: readonly CheckpointMeta[]): Promise<void> {
    const events: readonly SessionEvent[] = meta.map((m, i) => ({
      id: `ckpt-index-${i}`,
      type: 'system',
      sessionId,
      timestamp: m.ts,
      payload: m,
    }));
    await this.storage.save(CheckpointCatalog.indexKey(sessionId), events);
  }
  /**
   * 校验检查点标识（标签或会话 id）。
   * @param value 待校验值
   * @param field 出错信息中的字段名
   * @throws Error 不符合白名单时抛出（调用方按 fail-closed 返回失败）
   */
  public static assertSafeCheckpointId(value: string, field: string): void {
    if (!SAFE_CHECKPOINT_ID.test(value)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `${String(field)} 非法（仅允许字母数字与 _ -，长度 1–64）：${String(value.replace(/[\r\n]/g, ' ').slice(0, 80))}`,
      );
    }
  }

  /** 归一化正数选项（非法/非正回落默认）。
   * @param value 输入值。
   * @param fallback 默认值。
   * @returns 正数。
   */
  private static positiveOr(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : fallback;
  }
}
