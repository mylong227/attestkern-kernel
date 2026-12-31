import { createHash } from 'node:crypto';
import { realpathSync, type BigIntStats } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { WorkspaceFileWalker } from '../../util/api/workspaceFiles.ts';
import { WorkspaceGuard } from '../../util/api/workspace.ts';
import { GitWorkspaceSnapshot } from './gitWorkspaceSnapshot.ts';
import { BoundedFileObserver } from '../../util/api/fileAccess.ts';

/**
 * 只观测自验所用磁盘工作树。与宽容的搜索遍历不同，任何漏读、非常规文件、
 * 超限或扫描期间的身份变化都会使版本不可用。永不把文件正文交给模型。
 * Git 根按文件清单取样，安装依赖优先取包管理器标记。无法证明未保存的编辑器缓冲区。
 */
export class WorkspaceRevision {
  private readonly files = new BoundedFileObserver();

  public constructor(private readonly timeoutMs?: number,
    private readonly git: Pick<GitWorkspaceSnapshot, 'manifest'> = new GitWorkspaceSnapshot()) {}

  public async observe(
    workspaceRoot: string, signal?: AbortSignal, postimages?: ReadonlyMap<string, string>,
  ): Promise<string | undefined> {
    return (await this.inspect(workspaceRoot, signal, postimages)).revision;
  }

  /** 对宿主说明版本的证据边界。安装标记只描述依赖元数据，不能确认实际执行环境。 */
  public async inspect(
    workspaceRoot: string, signal?: AbortSignal, postimages?: ReadonlyMap<string, string>,
  ) {
    const unavailable = (reason: string) => ({ revision: undefined, reason, scope: 'unavailable' as const });
    if (this.timeoutMs && this.timeoutMs > 0) {
      const timeout = AbortSignal.timeout(this.timeoutMs);
      signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    }
    signal?.throwIfAborted();
    if (!workspaceRoot) return unavailable('missing-root');
    try {
      const root = await realpath(workspaceRoot);
      const guard = new WorkspaceGuard(root, realpathSync.native);
      const key = (path: string) => sep === '\\' ? path.toLowerCase() : path;
      const expected = new Map<string, string>();
      for (const [name, digest] of postimages ?? []) {
        const path = key(guard.resolveSafe(name));
        if (expected.has(path)) return unavailable('duplicate-postimage');
        expected.set(path, digest);
      }
      const repository = await this.exists(join(root, '.git'));
      const manifest = repository ? await this.git.manifest(root, signal) : undefined;
      const inventory = await this.inventory(guard, signal, manifest);
      if (typeof inventory === 'string') return unavailable(inventory);
      const { entries, missing } = inventory;
      const hash = createHash('sha256').update(JSON.stringify(root));
      let remaining = GitWorkspaceSnapshot.DEFAULT_MAX_TOTAL_BYTES;
      for (const [name, stat] of entries) {
        signal?.throwIfAborted();
        if (stat.isDirectory()) continue;
        if (stat.size > remaining) return unavailable('byte-limit');
        const path = guard.resolveSafe(name);
        const digest = await this.files.digest(path, stat, signal);
        if (!digest) return unavailable('unreadable-file');
        remaining -= Number(stat.size);
        if (expected.has(key(path)) && expected.get(key(path)) !== digest) return unavailable('postimage-changed');
        expected.delete(key(path));
        hash.update(JSON.stringify([name, this.files.identity(stat), digest]));
      }
      if (expected.size > 0) return unavailable('unobserved-postimage');
      // 复核每个目录，捕获枚举结束后添加、替换或移除的路径。
      for (const [name, stat] of entries) {
        signal?.throwIfAborted();
        const current = await lstat(guard.resolveSafe(name), { bigint: true });
        if (this.files.identity(stat) !== this.files.identity(current)) return unavailable('identity-changed');
      }
      signal?.throwIfAborted();
      for (const name of missing) {
        signal?.throwIfAborted();
        if (await this.exists(guard.resolveSafe(name))) return unavailable('path-reappeared');
      }
      if (manifest !== undefined && manifest !== await this.git.manifest(root, signal)) return unavailable('manifest-changed');
      if (root !== await realpath(workspaceRoot)) return unavailable('root-changed');
      return { revision: hash.digest('hex'), reason: 'observed', scope: repository ? 'git-manifest' as const : 'workspace' as const };
    } catch {
      signal?.throwIfAborted();
      return unavailable('observation-failed');
    }
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await lstat(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  private async inventory(
    guard: WorkspaceGuard,
    signal?: AbortSignal,
    manifest?: string,
  ) {
    const missing: string[] = [];
    const entries = new Map<string, BigIntStats>();
    const pending = [{ name: '.', depth: 0 }];
    if (manifest !== undefined) {
      const names = manifest.split('\0').filter(Boolean);
      if (names.length > WorkspaceFileWalker.DEFAULT_MAX_FILES) return 'file-limit' as const;
      if (manifest.includes('\ufffd')) return 'invalid-manifest' as const;
      for (const name of names) {
        signal?.throwIfAborted();
        const path = guard.resolveSafe(name);
        try {
          const file = await lstat(path, { bigint: true });
          if (!file.isFile() || file.nlink !== 1n) return 'unsafe-entry' as const;
          entries.set(name, file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          missing.push(name);
        }
      }
      pending.length = 0;
      entries.set('.', await lstat(guard.resolveSafe('.'), { bigint: true }));
      if (await this.exists(guard.resolveSafe('node_modules'))) pending.push({ name: 'node_modules', depth: 1 });
    }
    let count = 0;
    while (pending.length > 0) {
      const dir = pending.pop();
      if (!dir || dir.depth > WorkspaceFileWalker.DEFAULT_MAX_DEPTH) return 'depth-limit' as const;
      const path = guard.resolveSafe(dir.name);
      const info = await lstat(path, { bigint: true });
      if (!info.isDirectory()) return 'unsafe-directory' as const;
      entries.set(dir.name, info);
      if (dir.name === 'node_modules') {
        let installed = false;
        for (const marker of ['.package-lock.json', '.modules.yaml', '.yarn-state.yml']) {
          const name = join(dir.name, marker);
          const path = guard.resolveSafe(name);
          if (!await this.exists(path)) continue;
          const file = await lstat(path, { bigint: true });
          if (!file.isFile() || file.nlink !== 1n) return 'unsafe-dependency-marker' as const;
          entries.set(name, file);
          installed = true;
        }
        if (installed) continue;
      }
      for await (const entry of await opendir(path)) {
        signal?.throwIfAborted();
        if (++count > WorkspaceFileWalker.DEFAULT_MAX_FILES) return 'file-limit' as const;
        if (entry.name === '.git' || entry.name === '.attestkern') continue;
        const name = join(dir.name, entry.name);
        if (entry.isDirectory()) {
          pending.push({ name, depth: dir.depth + 1 });
        } else {
          if (!entry.isFile()) return 'unsafe-entry' as const;
          const file = await lstat(guard.resolveSafe(name), { bigint: true });
          if (!file.isFile() || file.nlink !== 1n) {
            return 'unsafe-entry' as const;
          }
          entries.set(name, file);
        }
      }
    }
    return { entries: [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), missing };
  }

}
