import { RequiredObserverError } from '../../../contracts/errors/requiredObserverError.ts';
import { log } from '../../util/api/logging.ts';
import { EventSequence } from '../../../foundation/eventSequence.ts';
import type { LiveSessionRewindPort } from '../../../contracts/ports/runtime/liveSessionRewindPort.ts';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { WorkspaceSnapshotPort } from '../../../contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import { AsyncFileLock } from '../../util/api/locks.ts';
import { atomicFileWriter, conditionalFileSet, BoundedFileObserver } from '../../util/api/fileAccess.ts';
import { SessionEventValidator } from './sessionEventValidator.ts';
import { CheckpointFileOwnership } from './checkpointFileOwnership.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import type { CheckpointRollbackState } from './checkpointRollbackState.ts';
import { snapshotFileIo } from './snapshotFileIo.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** Durable before-images allow an interrupted rollback to be retried safely. */
export class CheckpointRollbackJournal {
  private readonly observer = new BoundedFileObserver();
  private static readonly MAXIMUM_BYTES = 256 * 1024 * 1024;
  public constructor(
    private readonly path: string,
    private readonly storage: StoragePort,
    private readonly snapshotter: WorkspaceSnapshotPort | undefined,
    private readonly root: string | undefined,
    private readonly maximumBytes = CheckpointRollbackJournal.MAXIMUM_BYTES,
    private readonly rewind?: LiveSessionRewindPort,
    private readonly filesChanged?: (sessionId: string, paths: readonly string[]) => void,
    private readonly historyChanged?: (sessionId: string) => void,
    private readonly assertHistory?: (events: readonly SessionEvent[]) => void,
  ) {
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes <= 0 ||
        maximumBytes > CheckpointRollbackJournal.MAXIMUM_BYTES) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, "无效的回滚日志容量上限");
  }

  public async recover(sessionId: string): Promise<void> {
    return this.storage.withSessionLock === undefined
      ? this.recoverLocked(sessionId)
      : this.storage.withSessionLock(sessionId, () => this.recoverLocked(sessionId));
  }

  private async recoverLocked(sessionId: string): Promise<void> {
    if ((await this.read(sessionId)) === undefined) return;
    const lock = new AsyncFileLock(this.path);
    if (!(await lock.acquire())) throw new AttestError(ErrorCode.CONFLICT, '检查点回滚正在执行');
    try {
      await this.recoverPending(sessionId);
    } finally {
      lock.release();
    }
  }

  private async recoverPending(sessionId: string): Promise<void> {
    const state = await this.read(sessionId);
    if (state === undefined) return;
    this.assertHistory?.(state.beforeEvents);
    this.assertHistory?.(state.afterEvents);
    await this.restore(state, true);
    await this.finish(state);
  }

  public async apply(
    sessionId: string,
    target: readonly SessionEvent[] | ((current: readonly SessionEvent[]) => readonly SessionEvent[]),
    files: FileSnapshot | undefined,
    preview?: string | null,
  ): Promise<void> {
    const events = typeof target === 'function' ? target : () => target;
    return this.submit(sessionId, events, { files, preview });
  }

  /** 保留当前全部历史，在同一事务中追加文件变更与证据失效记录。 */
  public async restoreFiles(
    sessionId: string, validate: (current: readonly SessionEvent[]) => void,
    request: { readonly files: FileSnapshot; readonly preview: string; readonly label: string; readonly timestamp: string },
  ): Promise<void> {
    return this.submit(sessionId, current => { validate(current); return current; }, request);
  }

  private async submit(
    sessionId: string, events: (current: readonly SessionEvent[]) => readonly SessionEvent[],
    requested: { files: FileSnapshot | undefined; preview: string | null | undefined; label?: string; timestamp?: string },
  ): Promise<void> {
    const apply = () => this.applyLocked(sessionId, events, requested);
    return this.storage.withSessionLock === undefined ? apply() : this.storage.withSessionLock(sessionId, apply);
  }

  private async applyLocked(
    sessionId: string, events: (current: readonly SessionEvent[]) => readonly SessionEvent[],
    requested: Parameters<CheckpointRollbackJournal['submit']>[2],
  ): Promise<void> {
    snapshotFileIo.assertLocation(this.path);
    await mkdir(dirname(this.path), { recursive: true });
    snapshotFileIo.assertLocation(this.path);
    const lock = new AsyncFileLock(this.path);
    if (!(await lock.acquire())) throw new AttestError(ErrorCode.CONFLICT, '检查点回滚正在执行');
    try {
      if (await this.read(sessionId)) throw new AttestError(ErrorCode.CONFLICT, '请先完成上一次恢复并重新预览');
      const beforeEvents = await this.storage.load(sessionId);
      let afterEvents = events(beforeEvents);
      const { files, preview, label, timestamp } = requested;
      if (files?.entries.some(entry => entry.skipped)) {
        throw new AttestError(ErrorCode.CONFLICT, '文件快照不完整，无法安全地同时回退会话和工作区');
      }
      const observed = files && this.snapshotter
        ? await conditionalFileSet.capture(this.root ?? files.root, files) : undefined;
      if (files && observed && (preview !== undefined || this.snapshotter?.preview)) {
        const changing = conditionalFileSet.changes(observed.files, observed.files, files).target.entries.length > 0;
        if ((preview && preview !== observed.proof) || (changing && !preview)) {
          throw new AttestError(ErrorCode.CONFLICT, '回滚预览缺失或已过期，请核对文件和暂存区后重新预览');
        }
      }
      const operationId = randomUUID();
      if (label !== undefined) {
        if (!files || !observed || !preview || !timestamp) throw new AttestError(ErrorCode.CONFLICT, '文件恢复缺少确认范围');
        const seq = EventSequence.next(beforeEvents);
        if (!Number.isSafeInteger(seq)) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '事件序号已达上限');
        afterEvents = [...beforeEvents, {
          sessionId, seq, timestamp, id: operationId, type: 'turn_verification',
          payload: CheckpointFileOwnership.restoration(observed.files, files, label),
        }];
      }
      const state: CheckpointRollbackState = {
        ...(label === undefined ? { version: 2 } : { version: 3, mode: 'files' }),
        operationId, phase: 'prepared', sessionId,
        beforeEvents, afterEvents,
        ...(observed && { workspaceIdentity: observed.identity, beforeFiles: observed.files }),
        afterFiles: files,
      };
      await this.write(state);
      try {
        await this.restore({ ...state, phase: 'committed' });
        await this.write({ ...state, phase: 'committed' });
      } catch (error) {
        try {
          await this.restore(state);
          await this.finish(state);
        } catch (recoveryError) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new AggregateError([error, recoveryError], `回滚失败，恢复日志已保留：${detail}`);
        }
        throw error;
      }
      await this.finish({ ...state, phase: 'committed' });
    } finally {
      lock.release();
    }
  }

  private async finish(state: CheckpointRollbackState): Promise<void> {
    const pending = await this.read(state.sessionId);
    if (!pending || state.operationId !== pending.operationId || state.phase !== pending.phase ||
        JSON.stringify(state) !== JSON.stringify(pending)) {
      throw new AttestError(ErrorCode.CONFLICT, '恢复日志已被其他操作替换');
    }
    if (state.phase === 'committed') {
      if (state.mode !== 'files') await this.rewind?.rewind(state.sessionId, state.afterEvents.length);
      if (state.afterFiles) this.filesChanged?.(state.sessionId, state.afterFiles.entries.map(item => item.relPath));
      try {
        this.historyChanged?.(state.sessionId);
      } catch (error) {
        if (error instanceof RequiredObserverError) throw error;
        log.warn('checkpoint.history.notification_failed', { sessionId: state.sessionId });
      }
    }
    snapshotFileIo.assertLocation(this.path);
    await rm(this.path);
  }

  private async restore(state: CheckpointRollbackState, resuming = false): Promise<void> {
    const committed = state.phase === 'committed';
    const target = committed ? state.afterFiles : state.beforeFiles;
    const expected = committed ? state.beforeFiles : state.afterFiles;
    const events = committed ? state.afterEvents : state.beforeEvents;
    await this.checkHistory(state);
    if (target || expected) {
      if (!this.snapshotter) throw new AttestError(ErrorCode.NOT_CONFIGURED, '恢复回滚需要工作区快照适配器');
      if (state.version === 1 || !target || !expected || !state.workspaceIdentity || (resuming && !this.root)) {
        throw new AttestError(ErrorCode.CONFLICT, '回滚缺少配对前后像或原始工作区身份，保留日志');
      }
      const root = this.root ?? target.root;
      const current = await conditionalFileSet.capture(root, target);
      if (current.identity !== state.workspaceIdentity) {
        throw new AttestError(ErrorCode.CONFLICT, '回滚根目录或暂存区已变化，保留日志');
      }
      const change = conditionalFileSet.changes(current.files, expected, target);
      if (!resuming || change.target.entries.length) {
        await this.snapshotter.restore(root, change.target, { ...change.expected, identity: current.identity });
      }
      const restored = await conditionalFileSet.capture(root, target);
      if (restored.identity !== current.identity || conditionalFileSet.changes(restored.files, target, target).target.entries.length) {
        throw new AttestError(ErrorCode.CONFLICT, '回滚未能确认文件已就位，保留日志');
      }
      await this.checkHistory(state);
    }
    await this.storage.save(state.sessionId, events);
  }

  private async checkHistory(state: CheckpointRollbackState): Promise<void> {
    const current = await this.storage.load(state.sessionId);
    if (![state.beforeEvents, state.afterEvents].some(events =>
      current.length === events.length && SessionEventValidator.prefixRelation(current, events) === 'prefix')) {
      throw new AttestError(ErrorCode.CONFLICT, '回滚期间会话历史已变更，保留恢复日志');
    }
  }

  private async read(sessionId: string): Promise<CheckpointRollbackState | undefined> {
    snapshotFileIo.assertLocation(this.path);
    let found = false;
    try {
      const info = await lstat(this.path, { bigint: true });
      found = true;
      if (info.size > this.maximumBytes) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '回滚日志超过读取上限');
      const bytes = await this.observer.read(this.path, info, this.maximumBytes);
      if (!bytes) throw new AttestError(ErrorCode.CONFLICT, '回滚日志不是独立普通文件或读取期间被替换');
      const content = bytes.toString('utf8');
      const decoded = this.storage.journalCodec?.decode(content) ?? content;
      this.assertReadableSize(decoded);
      const state: unknown = JSON.parse(decoded);
      if (!Shape.isObject(state) || !Shape.literal(1, 2, 3)(state['version']) || state['sessionId'] !== sessionId ||
          (state['version'] === 3 ? state['mode'] !== 'files' : state['mode'] !== undefined) ||
          (state['version'] !== 1 && !Shape.matching(/^[a-f0-9-]{36}$/u)(state['operationId'])) ||
          (state['workspaceIdentity'] !== undefined && !Shape.matching(/^[a-f0-9]{64}$/u)(state['workspaceIdentity'])) ||
          !Shape.literal('prepared', 'committed')(state['phase']) ||
          !Shape.arrayOf(SessionEventValidator.isEvent)(state['beforeEvents']) ||
          !Shape.arrayOf(SessionEventValidator.isEvent)(state['afterEvents']) ||
          (state['beforeFiles'] !== undefined && !snapshotFileIo.isSnapshot(state['beforeFiles'])) ||
          (state['afterFiles'] !== undefined && !snapshotFileIo.isSnapshot(state['afterFiles']))) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的检查点恢复日志');
      }
      const journal = state as unknown as CheckpointRollbackState;
      for (const events of [journal.beforeEvents, journal.afterEvents]) {
        if (events.some((event) => event.sessionId !== sessionId)) throw new AttestError(ErrorCode.STORAGE_CORRUPT, "回滚日志含其他会话事件");
        SessionEventValidator.assertSequence(events);
      }
      if (journal.mode === 'files') this.assertFilesOnly(journal);
      return journal;
    } catch (error) {
      if (!found && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private assertFilesOnly(state: CheckpointRollbackState): void {
    const { beforeFiles, afterFiles, beforeEvents, afterEvents } = state;
    const tail = afterEvents.at(-1);
    if (!beforeFiles || !afterFiles || !afterFiles.entries.length ||
        beforeFiles.entries.length !== afterFiles.entries.length ||
        afterFiles.entries.some((item, i) => item.skipped || item.relPath !== beforeFiles.entries[i]?.relPath) ||
        afterEvents.length !== beforeEvents.length + 1 ||
        SessionEventValidator.prefixRelation(afterEvents, beforeEvents) !== 'prefix' ||
        tail?.id !== state.operationId || tail?.type !== 'turn_verification' ||
        !Shape.isObject(tail.payload) || !Shape.isString(tail.payload['label']) ||
        JSON.stringify(tail.payload) !== JSON.stringify(CheckpointFileOwnership.restoration(beforeFiles, afterFiles, tail.payload['label']))) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '文件恢复日志未保留原历史或文件范围不一致');
    }
  }

  private assertReadableSize(content: string): void {
    if (Buffer.byteLength(content, "utf8") > this.maximumBytes) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, "回滚日志超过读取上限，拒绝写入或恢复");
  }

  private async write(state: CheckpointRollbackState): Promise<void> {
    const plain = JSON.stringify(state);
    this.assertReadableSize(plain);
    const content = this.storage.journalCodec?.encode(plain) ?? plain;
    this.assertReadableSize(content);
    snapshotFileIo.assertLocation(this.path);
    await atomicFileWriter.write(this.path, content, {
      mode: 0o600, durable: true, beforeRenameAttempt: () => snapshotFileIo.assertLocation(this.path),
    });
  }
}
