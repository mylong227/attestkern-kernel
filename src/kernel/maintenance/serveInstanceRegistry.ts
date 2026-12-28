import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { atomicFileWriter } from '../util/api/fileAccess.ts';
import { AttestHome } from '../util/api/home.ts';
import type { ServeInstanceRecord } from './serveInstance/serveInstanceRecord.ts';

/** 管理指定进程的 serve 记录，退役时只移除属于自己的登记。 */
export class ServeInstanceRegistry {
  public constructor(
    private readonly pid: number,
    private readonly probe: (pid: number) => void,
    private readonly writer: Pick<typeof atomicFileWriter, 'writeSync'> = atomicFileWriter,
  ) {}

  public dirOf(home?: string): string {
    return AttestHome.dir(home);
  }

  public pathFor(port: number, home?: string): string {
    return join(this.dirOf(home), `serve-${String(port)}.pid`);
  }

  public announce(record: ServeInstanceRecord, path?: string): string {
    const target = path ?? this.pathFor(record.port);
    this.writer.writeSync(target, `${JSON.stringify(record, null, 2)}\n`);
    return target;
  }

  public read(path: string): ServeInstanceRecord | null {
    if (!existsSync(path)) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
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

  public retire(path: string): boolean {
    const record = this.read(path);
    if (record === null || record.pid !== this.pid) return false;
    rmSync(path, { force: true });
    return true;
  }

  public sweep(
    path: string,
    aliveFn: (pid: number) => boolean = (pid) => this.isAlive(pid),
  ): { readonly swept: boolean; readonly record: ServeInstanceRecord | null } {
    const record = this.read(path);
    if (record === null || aliveFn(record.pid)) return { swept: false, record };
    rmSync(path, { force: true });
    return { swept: true, record };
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
      const record = this.read(path);
      if (record !== null && aliveFn(record.pid)) continue;
      // 清除无效登记，但不能把它计为已识别的死进程。
      if (!dryRun) rmSync(path, { force: true });
      if (record !== null) swept.push(record);
    }
    return swept;
  }
}

/** 当前进程使用的系统探针只检查存活性，不发送终止信号。 */
export const serveInstanceRegistry = Object.freeze(
  new ServeInstanceRegistry(process.pid, (pid) => process.kill(pid, 0)),
);
