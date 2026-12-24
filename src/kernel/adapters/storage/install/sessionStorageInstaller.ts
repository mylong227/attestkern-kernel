import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { StoragePort } from '../../../../contracts/ports/memory/storage/storagePort.ts';
import { JsonlStorage } from '../jsonlStorage.ts';
import { SessionAttachmentSpiller } from '../sessionAttachmentSpiller.ts';
import { SqliteStorage } from '../sqliteStorage.ts';

/** 根据实际会话存储位置装配持久化资源。运行时只关闭自己新建的存储。 */
export class SessionStorageInstaller {
  public constructor(private readonly ensureDirectory: (path: string) => void) {}

  /** 子代事件文件归属隔离工作区。宿主注入的其他端口保持原引用。 */
  public forSubagent(storage: StoragePort, workspaceRoot: string): StoragePort {
    const dir = join(workspaceRoot, '.attestkern-storage');
    this.ensureDirectory(dir);
    if (storage instanceof JsonlStorage) return new JsonlStorage(dir);
    if (storage instanceof SqliteStorage) return new SqliteStorage(join(dir, 'events.db'));
    return storage;
  }

  /** 仅 JSONL 的 location 是附件可用的会话目录。SQLite 的 location 是库文件。 */
  public attachments(storage: StoragePort | undefined): SessionAttachmentSpiller | undefined {
    if (storage?.name !== 'jsonl' || storage.location === undefined) return undefined;
    return new SessionAttachmentSpiller(storage.location);
  }
}

export const sessionStorageInstaller = new SessionStorageInstaller(dir => mkdirSync(dir, { recursive: true }));
