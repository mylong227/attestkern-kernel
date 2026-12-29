import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { FileLock } from '../util/api/locks.ts';
import { atomicFileWriter } from '../util/api/fileAccess.ts';
import { AttestHome } from '../util/api/home.ts';
import type { ServeInstanceRecord } from './serveInstance/serveInstanceRecord.ts';

const registryFiles = {
  writer: atomicFileWriter,
  lockFor: (path: string): FileLock => new FileLock(path),
};

/** 管理指定进程的 serve 记录，退役时只移除属于自己的登记。 */
export class ServeInstanceRegistry {
  public constructor(
    private readonly pid: number,
    private readonly probe: (pid: number) => void,
    private readonly files: {
      readonly writer: Pick<typeof atomicFileWriter, 'writeSync'>;
      readonly lockFor: (path: string) => FileLock;
    } = registryFiles,
  ) {}

  public dirOf(home?: string): string {
    return AttestHome.dir(home);
  }

  public pathFor(port: number, home?: string): string {
    return join(this.dirOf(home), `serve-${String(port)}.pid`);
  }

  public announce(record: ServeInstanceRecord, path?: string): string {
    const target = path ?? this.pathFor(record.port);
    const locked = this.files.lockFor(target).withLock((guard) => {
      this.files.writer.writeSync(target, `${JSON.stringify(record, null, 2)}\n`, { beforeRenameAttempt: guard });
    });
    if (!locked) throw new AttestError(ErrorCode.CONFLICT, 'serve 实例记录正在更新');
    return target;
  }

  public read(path: string): ServeInstanceRecord | null {
    return this.parse(this.source(path));
  }

  private source(path: string): string | undefined {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  private parse(source: string | undefined): ServeInstanceRecord | null {
    if (source === undefined) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(source) as unknown;
    } catch {
      return null;
    }
    if (parsed === null || typeof parsed !== 'object') return null;
    const raw = parsed as Record<string, unknown>;
    const pid = raw['pid'];
    const port = raw['port'];
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
    if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0) return null;
    return {
      pid,
      port,
      host: typeof raw['host'] === 'string' ? raw['host'] : '',
      startedAt: typeof raw['startedAt'] === 'string' ? raw['startedAt'] : '',
      workspace: typeof raw['workspace'] === 'string' ? raw['workspace'] : '',
      version: typeof raw['version'] === 'string' ? raw['version'] : '',
    };
  }

  public isAlive(pid: number, probe: (pid: number) => void = this.probe): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      probe(pid);
      return true;
    } catch (error) {
      // EPERM：进程存在但无权限发信号 ⇒ 存活。其余（ESRCH / EINVAL）按不存在处理。
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  }

  /** 探针在锁外执行。只删除判活时读到的原文，避免误删同端口甚至同 PID 的新登记。 */
  private removeUnchanged(path: string, observed: string | undefined): boolean {
    if (observed === undefined) return false;
    const lock = this.files.lockFor(path);
    if (!lock.tryAcquire()) return false;
    try {
      if (this.source(path) !== observed) return false;
      lock.assertHeld();
      rmSync(path);
      return true;
    } finally {
      lock.release();
    }
  }

  public retire(path: string): boolean {
    const source = this.source(path);
    return this.parse(source)?.pid === this.pid && this.removeUnchanged(path, source);
  }

  public sweep(
    path: string,
    aliveFn: (pid: number) => boolean = (pid) => this.isAlive(pid),
  ): { readonly swept: boolean; readonly record: ServeInstanceRecord | null } {
    const source = this.source(path);
    const record = this.parse(source);
    const swept = record !== null && !aliveFn(record.pid) && this.removeUnchanged(path, source);
    return { swept, record };
  }

  public sweepAll(
    home?: string,
    aliveFn: (pid: number) => boolean = (pid) => this.isAlive(pid),
    dryRun: boolean = false,
  ): readonly ServeInstanceRecord[] {
    const dir = this.dirOf(home);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    const swept: ServeInstanceRecord[] = [];
    for (const name of names) {
      if (!name.startsWith('serve-') || !name.endsWith('.pid')) continue;
      const path = join(dir, name);
      const source = this.source(path);
      const record = this.parse(source);
      if (record !== null && aliveFn(record.pid)) continue;
      // 清除无效登记，但不能把它计为已识别的死进程。
      if (!dryRun && !this.removeUnchanged(path, source)) continue;
      if (record !== null) swept.push(record);
    }
    return swept;
  }
}

/** 当前进程使用的系统探针只检查存活性，不发送终止信号。 */
export const serveInstanceRegistry = Object.freeze(
  new ServeInstanceRegistry(process.pid, (pid) => process.kill(pid, 0)),
);
