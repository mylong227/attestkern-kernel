import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../../../contracts/errors/attestError.ts';
import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { StoragePort } from '../../../../contracts/ports/memory/storage/storagePort.ts';
import { JsonlStorage } from '../jsonlStorage.ts';
import { SessionAttachmentSpiller } from '../sessionAttachmentSpiller.ts';
import { SqliteStorage } from '../sqliteStorage.ts';

/** 根据实际会话存储位置装配持久化资源。运行时只关闭自己新建的存储。 */
export class SessionStorageInstaller {
  public constructor(private readonly ensureDirectory: (path: string) => void) {}

  /** 只在受信用户目录下创建存档，工作区别名解析到同一范围，租户名不拼接为路径。 */
  public forWorkspace(kind: 'jsonl' | 'sqlite', sessions: string, scope: {
    readonly workspaceRoot: string;
    readonly tenantId: string | undefined;
  }): StoragePort {
    try {
      const root = realpathSync.native(scope.workspaceRoot);
      if (!statSync(root).isDirectory()) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '工作区必须是目录');
      const id = createHash('sha256').update(JSON.stringify([root, scope.tenantId])).digest('hex');
      this.ensureDirectory(sessions);
      const directory = join(realpathSync.native(sessions), id);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (realpathSync.native(directory) !== directory) {
        throw new AttestError(ErrorCode.PERMISSION_DENIED, '会话目录不能重定向到其他作用域');
      }
      // 读权限不足以证明后续的原子写与会话锁可用。
      rmdirSync(mkdtempSync(join(directory, '.open-')));
      if (kind === 'jsonl') return new JsonlStorage(directory);
      const file = join(directory, 'events.db');
      const info = lstatSync(file, { throwIfNoEntry: false });
      if (info && (!info.isFile() || info.nlink !== 1)) {
        throw new AttestError(ErrorCode.PERMISSION_DENIED, 'SQLite 会话库必须是独立的普通文件');
      }
      return new SqliteStorage(file, 'managed');
    } catch (cause) {
      if (cause instanceof AttestError) throw cause;
      throw new AttestError(ErrorCode.NOT_READY, '无法打开持久会话存储，请检查工作区与用户目录权限', { cause });
    }
  }

  /** 子代事件文件归属隔离工作区。宿主注入的其他端口保持原引用。 */
  public forSubagent(storage: StoragePort, workspaceRoot: string): StoragePort {
    const dir = join(workspaceRoot, SessionStorageInstaller.CHILD_DIRECTORY);
    this.ensureDirectory(dir);
    if (storage instanceof JsonlStorage) return new JsonlStorage(dir);
    if (storage instanceof SqliteStorage) return new SqliteStorage(join(dir, 'events.db'));
    return storage;
  }

  /** 仅 JSONL 的 location 是附件可用的会话目录。SQLite 的 location 是库文件。 */
  private static readonly CHILD_DIRECTORY = '.attestkern-storage';

  public async transfer(storage: StoragePort, root: string, events: readonly SessionEvent[]): Promise<void> {
    if (!(storage instanceof JsonlStorage)) return;
    await this.attachments(storage)!.importFrom(root, SessionStorageInstaller.CHILD_DIRECTORY, events);
  }

  public attachments(storage: StoragePort | undefined): SessionAttachmentSpiller | undefined {
    if (storage?.name !== 'jsonl' || storage.location === undefined) return undefined;
    return new SessionAttachmentSpiller(storage.location);
  }
}

export const sessionStorageInstaller = new SessionStorageInstaller(dir => mkdirSync(dir, { recursive: true }));
