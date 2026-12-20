import { mkdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { FileSnapshot } from '../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { FileSnapshotEntry } from '../../contracts/ports/tool/workspaceSnapshot/fileSnapshotEntry.ts';
import type { WorkspaceSnapshotPort } from '../../contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import { AsyncFileLock } from '../util/concurrency/asyncFileLock.ts';
import { AtomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import { SessionEventValidator } from '../util/sessionEventValidator.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { CheckpointRollbackState } from './checkpointRollbackState.ts';
import { SnapshotFileIo } from './snapshotFileIo.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** Durable before-images allow an interrupted rollback to be retried safely. */
export class CheckpointRollbackJournal {
  private static readonly MAXIMUM_BYTES = 256 * 1024 * 1024;
  public constructor(
    private readonly path: string,
    private readonly storage: StoragePort,
    private readonly snapshotter: WorkspaceSnapshotPort | undefined,
    private readonly root: string | undefined,
    private readonly maximumBytes = CheckpointRollbackJournal.MAXIMUM_BYTES,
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
    await this.restore(state);
    await rm(this.path);
  }

  public async apply(
    sessionId: string, events: readonly SessionEvent[], files: FileSnapshot | undefined,
  ): Promise<void> {
    return this.storage.withSessionLock === undefined
      ? this.applyLocked(sessionId, events, files)
      : this.storage.withSessionLock(sessionId, () => this.applyLocked(sessionId, events, files));
  }

  private async applyLocked(
    sessionId: string, events: readonly SessionEvent[], files: FileSnapshot | undefined,
  ): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const lock = new AsyncFileLock(this.path);
    if (!(await lock.acquire())) throw new AttestError(ErrorCode.CONFLICT, '检查点回滚正在执行');
    try {
      await this.recoverPending(sessionId);
      const state: CheckpointRollbackState = {
        version: 1, phase: 'prepared', sessionId,
        beforeEvents: await this.storage.load(sessionId), afterEvents: events,
        beforeFiles: files === undefined ? undefined : await this.captureBefore(files),
        afterFiles: files,
      };
      await this.write(state);
      try {
        await this.restore({ ...state, phase: 'committed' });
        await this.write({ ...state, phase: 'committed' });
      } catch (error) {
        try {
          await this.restore(state);
          await rm(this.path);
        } catch (recoveryError) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new AggregateError([error, recoveryError], `回滚失败，恢复日志已保留：${detail}`);
        }
        throw error;
      }
      await rm(this.path);
    } finally {
      lock.release();
    }
  }

  private async captureBefore(target: FileSnapshot): Promise<FileSnapshot> {
    const root = await realpath(this.root ?? target.root);
    const entries: FileSnapshotEntry[] = [];
    for (const entry of target.entries) {
      if (entry.skipped) continue;
      const path = resolve(root, entry.relPath);
      if (!path.startsWith(root + sep)) throw new AttestError(ErrorCode.PATH_OUTSIDE_WORKSPACE, '回滚快照路径越界');
      try {
        const canonical = await realpath(path);
        if (!canonical.startsWith(root + sep)) throw new AttestError(ErrorCode.PATH_OUTSIDE_WORKSPACE, '回滚快照链接越界');
        entries.push({ relPath: entry.relPath, content: (await readFile(path)).toString('base64'), encoding: 'base64' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        entries.push({ relPath: entry.relPath, content: null });
      }
    }
    return { root, entries };
  }

  private async restore(state: CheckpointRollbackState): Promise<void> {
    const committed = state.phase === 'committed';
    const files = committed ? state.afterFiles : state.beforeFiles;
    if (files !== undefined) {
      if (this.snapshotter === undefined) throw new AttestError(ErrorCode.NOT_CONFIGURED, '恢复回滚需要工作区快照适配器');
      await this.snapshotter.restore(this.root ?? files.root, files);
    }
    await this.storage.save(state.sessionId, committed ? state.afterEvents : state.beforeEvents);
  }

  private async read(sessionId: string): Promise<CheckpointRollbackState | undefined> {
    try {
      if ((await stat(this.path)).size > this.maximumBytes) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '回滚日志超过读取上限');
      const content = await readFile(this.path, 'utf8');
      const decoded = this.storage.journalCodec?.decode(content) ?? content;
      this.assertReadableSize(decoded);
      const state: unknown = JSON.parse(decoded);
      if (!Shape.isObject(state) || state['version'] !== 1 || state['sessionId'] !== sessionId ||
          !Shape.literal('prepared', 'committed')(state['phase']) ||
          !Shape.arrayOf(SessionEventValidator.isEvent)(state['beforeEvents']) ||
          !Shape.arrayOf(SessionEventValidator.isEvent)(state['afterEvents']) ||
          (state['beforeFiles'] !== undefined && !SnapshotFileIo.isSnapshot(state['beforeFiles'])) ||
          (state['afterFiles'] !== undefined && !SnapshotFileIo.isSnapshot(state['afterFiles']))) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的检查点恢复日志');
      }
      const journal = state as unknown as CheckpointRollbackState;
      for (const events of [journal.beforeEvents, journal.afterEvents]) {
        if (events.some((event) => event.sessionId !== sessionId)) throw new AttestError(ErrorCode.STORAGE_CORRUPT, "回滚日志含其他会话事件");
        SessionEventValidator.assertSequence(events);
      }
      return journal;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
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
    await AtomicFileWriter.write(this.path, content, { mode: 0o600, durable: true });
  }
}
