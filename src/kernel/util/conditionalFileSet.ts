import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { FileSnapshot } from '../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { FileSnapshotEntry } from '../../contracts/ports/tool/workspaceSnapshot/fileSnapshotEntry.ts';
import { atomicFileWriter } from './concurrency/atomicFileWriter.ts';
import { BoundedFileObserver } from './boundedFileObserver.ts';

/** 回滚专用的条件文件操作。缺失是可比较的一个值，其他读取失败均不能当作缺失。 */
export class ConditionalFileSet {
  public static readonly MAX_FILE_BYTES = 2 * 1024 * 1024;
  public static readonly MAX_TOTAL_BYTES = 32 * 1024 * 1024;

  public constructor(private readonly observer: BoundedFileObserver) {}

  /** 不依赖 git 子进程。非标准工作树或 index.lock 均不冒充可辨认的暂存区。 */
  private pointer(path: string): string {
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 4096n || realpathSync(path) !== path) {
      this.conflict('工作树元数据格式不符');
    }
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const matches = () => this.observer.identity(fstatSync(fd, { bigint: true })) === this.observer.identity(stat);
      const bytes = Buffer.alloc(Number(stat.size));
      if (!matches() || readSync(fd, bytes) !== bytes.length || !matches()) this.conflict('工作树元数据已变化');
      const value = bytes.toString('utf8').replace(/\r?\n$/, '');
      if (!value || /[\r\n\0]/u.test(value)) this.conflict('无效的工作树路径');
      return value;
    } finally {
      closeSync(fd);
    }
  }

  private metadata(root: string): string {
    const file = join(root, '.git');
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    const line = this.pointer(file);
    if (!line.startsWith('gitdir: ')) this.conflict('无效的工作树元数据');
    const dir = resolve(root, line.slice(8));
    const common = dirname(dirname(dir));
    if (dirname(dir) !== join(common, 'worktrees') || realpathSync(dir) !== dir
      || resolve(dir, this.pointer(join(dir, 'gitdir'))) !== file
      || resolve(dir, this.pointer(join(dir, 'commondir'))) !== common) {
      this.conflict('链接工作树与仓库元数据不匹配');
    }
    return dir;
  }

  private scope(root: string): string {
    const base = lstatSync(root, { bigint: true });
    if (!base.isDirectory() || realpathSync(root) !== resolve(root)) this.conflict('工作区根身份不明');
    const metadata = this.metadata(root);
    const git = lstatSync(metadata, { bigint: true, throwIfNoEntry: false });
    const key = [resolve(root), base.dev, base.ino, metadata].join('/');
    if (!git) return key + '/plain';
    if (!git.isDirectory() || lstatSync(join(metadata, 'index.lock'), { throwIfNoEntry: false })) {
      this.conflict('暂存区不可核实或正在写入');
    }
    const index = lstatSync(join(metadata, 'index'), { bigint: true, throwIfNoEntry: false });
    if (index && (!index.isFile() || index.nlink !== 1n)) this.conflict('暂存区文件身份不明');
    return [key, git.dev, git.ino, index ? this.observer.identity(index) : 'empty'].join('/');
  }

  public async identity(root: string): Promise<string> {
    const scope = this.scope(root);
    const hash = createHash('sha256').update(scope);
    const path = join(this.metadata(root), 'index');
    const index = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (index) {
      const bytes = await this.observer.read(path, index, ConditionalFileSet.MAX_TOTAL_BYTES);
      if (!bytes) this.conflict('暂存区不可读或超过上限');
      hash.update(bytes);
    }
    if (scope !== this.scope(root)) this.conflict('暂存区在读取期间发生变化');
    return hash.digest('hex');
  }

  private path(root: string, relative: string): string {
    const names = relative.split('/');
    if (relative.length > 4096 || names.length > 64 || /[\\:\x00-\x1f]/.test(relative) ||
        names.some(part => !part || /[. ]$/.test(part) || /^(?:\.git|\.attestkern(?:-checkpoints)?)$/i.test(part))) {
      throw new AttestError(ErrorCode.PATH_OUTSIDE_WORKSPACE, '回滚快照路径越界');
    }
    let current = root;
    for (const [index, name] of names.entries()) {
      current = join(current, name);
      const part = lstatSync(current, { throwIfNoEntry: false });
      if (!part) break;
      if (part.isSymbolicLink()) this.conflict('回滚快照链接越界');
      if (index < names.length - 1 ? !part.isDirectory() : !part.isFile() || part.nlink !== 1) {
        this.conflict('回滚目标不是独立的普通文件');
      }
    }
    return resolve(root, relative);
  }

  private bytes(entry: FileSnapshotEntry): Buffer | null {
    if (entry.content === null) return null;
    const encoding = entry.encoding ?? 'utf8';
    if (typeof entry.content !== 'string' || Buffer.byteLength(entry.content, encoding) > ConditionalFileSet.MAX_FILE_BYTES) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '回滚目标超过读取上限或格式无效');
    }
    const data = Buffer.from(entry.content, encoding);
    if (data.toString(encoding) !== entry.content) this.conflict('回滚目标编码无效');
    return data;
  }

  private same(left: FileSnapshotEntry, right: FileSnapshotEntry): boolean {
    const a = this.bytes(left);
    const b = this.bytes(right);
    return a === null || b === null ? a === b : a.equals(b);
  }

  private async observe(root: string, relPath: string, budget: number) {
    const path = this.path(root, relPath);
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!info) return { path, stamp: 'absent', data: null };
    if (info.size > Math.min(ConditionalFileSet.MAX_FILE_BYTES, budget)) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '回滚文件超过读取上限');
    }
    const data = await this.observer.read(path, info, budget);
    if (!data || this.path(root, relPath) !== path) this.conflict('回滚文件在读取期间被替换');
    return { path, stamp: this.observer.identity(info), data };
  }

  /** 预览摘要同时绑定目标、实际前像、根、暂存区和文件身份，不持有内容缓存。 */
  public async capture(root: string, target: FileSnapshot) {
    if (resolve(target.root) !== resolve(root)) this.conflict('回滚快照根目录不匹配');
    if (target.entries.length > 4096) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '回滚条目超过上限');
    const identity = await this.identity(root);
    if (target.workspaceIdentity !== undefined && target.workspaceIdentity !== identity) {
      this.conflict('工作区根或暂存区自检查点以来已经变化');
    }
    const proof = createHash('sha256').update(identity);
    const entries: FileSnapshotEntry[] = [];
    const seen = new Set<string>();
    const parents = new Set<string>();
    let remaining = ConditionalFileSet.MAX_TOTAL_BYTES;
    for (const item of target.entries) {
      if (item.skipped) continue;
      const key = item.relPath.toLowerCase();
      if (seen.has(key) || parents.has(key)) this.conflict('重复或重叠回滚路径');
      if (key.length > 4096 || key.split('/').length > 64) this.conflict('回滚路径超过上限');
      for (let slash = key.indexOf('/'); slash >= 0; slash = key.indexOf('/', slash + 1)) {
        const parent = key.slice(0, slash);
        if (seen.has(parent)) this.conflict('重叠回滚路径');
        parents.add(parent);
      }
      seen.add(key);
      const observed = await this.observe(root, item.relPath, remaining);
      const desired = this.bytes(item);
      remaining -= Math.max(observed.data?.length ?? 0, desired?.length ?? 0);
      if (remaining < 0) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '回滚内容超过读取上限');
      const content = observed.data?.toString('base64') ?? null;
      entries.push({ relPath: item.relPath, content, encoding: 'base64' });
      proof.update(JSON.stringify([item.relPath, observed.stamp, content, desired?.toString('base64') ?? null]));
    }
    if (identity !== await this.identity(root)) this.conflict('工作区或暂存区身份已变更');
    return { files: { root, entries }, identity, proof: proof.digest('hex') };
  }

  /** 整批预检。已处于目标值则跳过，只有另一个已知值才有资格进入写集合。 */
  public changes(current: FileSnapshot, expected: FileSnapshot, target: FileSnapshot) {
    const from = expected.entries.filter(entry => !entry.skipped);
    const to = target.entries.filter(entry => !entry.skipped);
    if (from.length !== to.length || from.length !== current.entries.length ||
        resolve(expected.root) !== resolve(current.root) || resolve(target.root) !== resolve(current.root)) {
      this.conflict('回滚快照范围不一致');
    }
    const prior: FileSnapshotEntry[] = [];
    const entries: FileSnapshotEntry[] = [];
    for (const [index, item] of current.entries.entries()) {
      const before = from[index];
      const after = to[index];
      if (!before || !after || before.relPath !== item.relPath || after.relPath !== item.relPath) {
        this.conflict('回滚日志路径不匹配');
      }
      if (this.same(item, after)) continue;
      if (!this.same(item, before)) this.conflict('回滚目标已有外部修改，保留当前文件和恢复日志');
      prior.push(before);
      entries.push(after);
    }
    return { expected: { root: current.root, entries: prior }, target: { ...target, entries } };
  }

  /** 写入前复核当前字节。每次同目录原子替换重试前再同步核验身份。 */
  public async replace(root: string, target: FileSnapshot, expected: FileSnapshot & { readonly identity: string }): Promise<void> {
    const scope = this.scope(root);
    if (await this.identity(root) !== expected.identity) this.conflict('回滚期间暂存区发生变化');
    for (const [index, entry] of target.entries.entries()) {
      const prior = expected.entries[index];
      if (!prior || prior.relPath !== entry.relPath || scope !== this.scope(root)) this.conflict('回滚范围或暂存区不匹配');
      const current = await this.observe(root, entry.relPath, ConditionalFileSet.MAX_FILE_BYTES);
      const before = this.bytes(prior);
      if (current.data === null || before === null ? current.data !== before : !current.data.equals(before)) {
        this.conflict('写入前回滚目标已变化');
      }
      const check = (): void => {
        if (scope !== this.scope(root)) this.conflict('回滚期间根或暂存区身份不匹配');
        const path = this.path(root, entry.relPath);
        const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if ((info ? this.observer.identity(info) : 'absent') !== current.stamp) this.conflict('替换前文件已变更');
      };
      const bytes = this.bytes(entry);
      check();
      if (bytes === null) {
        if (current.data !== null) unlinkSync(current.path);
      } else {
        await mkdir(dirname(current.path), { recursive: true });
        check();
        await atomicFileWriter.writeBytes(current.path, bytes, { durable: true, beforeRenameAttempt: check });
      }
    }
  }

  private conflict(reason: string): never {
    throw new AttestError(ErrorCode.CONFLICT, reason);
  }
}

export const conditionalFileSet = new ConditionalFileSet(new BoundedFileObserver());
