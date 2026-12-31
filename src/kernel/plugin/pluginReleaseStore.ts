import { dirname, join, resolve } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { AsyncFileLock } from '../util/api/locks.ts';
import { PluginTrustStore } from './pluginTrustStore.ts';
import { PluginArtifacts } from './pluginArtifacts.ts';
import type { PluginRelease } from './pluginRelease.ts';
import type { PluginUpgradeJournal } from './pluginUpgradeJournal.ts';
import type { PluginRegistryOptions } from './pluginRegistry/pluginRegistryOptions.ts';
import { Manifest } from './manifest.ts';

/** 按宿主和目标目录保存批准代次。在普通插件扫描前按实际磁盘状态收敛未决切换。 */
export class PluginReleaseStore {
  private static readonly DIGEST = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly RELEASE = Shape.objectOf({
    id: Shape.matching(/^[a-f0-9-]{36}$/u),
    source: Shape.literal('bundled', 'local', 'remote'),
    version: Shape.isString, entry: Shape.isString, dataVersion: Shape.isString,
    permissions: Shape.arrayOf(Shape.isString), signature: Shape.literal('verified', 'unsigned'),
    artifact: PluginReleaseStore.DIGEST, approvalDigest: PluginReleaseStore.DIGEST, policyDigest: PluginReleaseStore.DIGEST,
  });
  private static readonly JOURNAL = Shape.objectOf({
    name: Shape.isString, hadData: Shape.isBoolean,
    previous: PluginReleaseStore.RELEASE, next: PluginReleaseStore.RELEASE,
    dataSnapshot: PluginReleaseStore.DIGEST, migratedSnapshot: PluginReleaseStore.DIGEST,
    stage: Shape.literal('migration', 'stopping', 'directory', 'trust', 'activation', 'committed'),
  });
  public readonly trust: PluginTrustStore;
  public readonly scope: string;
  private readonly root: string;
  private readonly dataRoot: string;
  private readonly dataScope: string;

  public constructor(
    private readonly options: Pick<PluginRegistryOptions, 'pluginsDir' | 'home' | 'workspaceRoot'>,
    public readonly artifacts = new PluginArtifacts(),
  ) {
    const target = resolve(options.pluginsDir);
    const pathScope = (path: string) => PluginTrustStore.digestOf(process.platform === 'win32' ? path.toLowerCase() : path);
    this.scope = pathScope(target);
    this.trust = new PluginTrustStore(options.home, this.scope);
    this.root = join(dirname(this.trust.path), 'plugin-releases', this.scope);
    this.dataRoot = resolve(options.workspaceRoot ? join(options.workspaceRoot, '.attestkern') : dirname(target), 'plugin-store');
    this.dataScope = pathScope(this.dataRoot);
  }

  public directory(name: string): string {
    return join(this.options.pluginsDir, Manifest.safeName(name));
  }

  public data(name: string): string {
    if (existsSync(this.dataRoot) && lstatSync(this.dataRoot).isSymbolicLink()) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件数据目录拒绝符号链接');
    }
    return join(this.dataRoot, Manifest.safeName(name));
  }

  public async lease(name: string, purpose: 'write' | 'runtime'): Promise<AsyncFileLock> {
    const lock = new AsyncFileLock(join(this.root, Manifest.safeName(name), purpose), { waitMs: 0 });
    if (!await lock.acquire()) throw new AttestError(ErrorCode.CONFLICT, '插件正在其他实例中运行或切换');
    return lock;
  }

  public current(name: string): PluginRelease | undefined {
    const path = join(this.root, Manifest.safeName(name), 'current.json');
    if (!existsSync(path)) return undefined;
    const release = this.read(path);
    this.require(PluginReleaseStore.RELEASE(release));
    return release as PluginRelease;
  }

  public forget(name: string): void {
    rmSync(join(this.root, name, 'current.json'), { force: true });
  }

  /** 同一代次的入口及其相对依赖有独立路径，模块缓存不会把旧代码当成新版。 */
  public verified(name: string, release: PluginRelease): string {
    const files = this.artifacts.read(this.directory(name));
    const text = files.get(PluginArtifacts.MANIFEST)!.toString();
    const trust = this.trust.decide(name, text);
    this.require(this.artifacts.digest(files) === release.artifact &&
      trust.source === release.source && trust.releaseId === release.id);
    const path = join(this.root, name, release.id, 'code');
    if (!existsSync(path)) this.artifacts.write(path, files);
    this.require(this.artifacts.digest(this.artifacts.read(path)) === release.artifact);
    return path;
  }

  /** 首装先写意图，再发布文件和批准。current 写成前的中断一律撤销。 */
  public install(name: string, release: PluginRelease, files: Map<string, Buffer>): void {
    const target = this.directory(name);
    const intent = join(this.root, name, 'install.json');
    const staged = this.candidate(release);
    this.write(intent, release);
    try {
      this.artifacts.write(staged, files);
      mkdirSync(this.options.pluginsDir, { recursive: true });
      renameSync(staged, target);
      this.grant(name, release);
    } catch (error) {
      this.recoverInstall(name, intent);
      throw error;
    }
    rmSync(intent);
  }

  private recoverInstall(name: string, intent: string): void {
    const record = this.read(intent);
    this.require(PluginReleaseStore.RELEASE(record));
    const release = record as PluginRelease;
    const current = this.current(name);
    const active = this.directory(name);
    const staged = this.candidate(release);
    if (current) {
      this.require(current.id === release.id);
      this.verified(name, release);
    } else {
      if (existsSync(active)) {
        this.require(this.artifacts.digest(this.artifacts.read(active)) === release.artifact);
        renameSync(active, staged);
      }
      this.require(this.trust.revoke(name));
      rmSync(staged, { recursive: true, force: true });
    }
    rmSync(intent);
  }

  /** 持有写锁和运行锁。先记录代次，再隔离目录，最后清除批准记录。 */
  public remove(name: string): void {
    const active = this.directory(name);
    const current = this.current(name);
    const intent = join(this.root, name, 'remove.json');
    const recovering = existsSync(intent);
    const record = recovering ? this.read(intent) : current;
    if (!record && !recovering) {
      if (!this.trust.revoke(name)) throw new AttestError(ErrorCode.CONFLICT, '插件信任记录撤销失败');
      rmSync(active, { recursive: true, force: true });
      return;
    }
    this.require(PluginReleaseStore.RELEASE(record));
    const release = record as PluginRelease;
    const removed = join(dirname(this.options.pluginsDir), '.' + release.id + '.removed');
    if (recovering) {
      this.require(current ? current.id === release.id && current.artifact === release.artifact : !existsSync(active));
      if (existsSync(active)) {
        this.require(!existsSync(removed) && this.artifacts.digest(this.artifacts.read(active)) === release.artifact);
      }
    } else {
      this.require(!existsSync(removed));
      this.write(intent, release);
    }
    try {
      if (!this.trust.revoke(name)) throw new AttestError(ErrorCode.CONFLICT, '插件信任记录撤销失败');
    } catch (error) {
      if (!recovering) rmSync(intent);
      throw error;
    }
    if (existsSync(active)) renameSync(active, removed);
    this.forget(name);
    rmSync(removed, { recursive: true, force: true });
    rmSync(intent);
  }

  public save(journal: PluginUpgradeJournal): void {
    this.write(join(this.root, journal.name, 'pending.json'), journal);
  }

  public pending(): string[] {
    return existsSync(this.root)
      ? readdirSync(this.root).filter((entry) =>
          ['pending.json', 'install.json', 'remove.json'].some(file => existsSync(join(this.root, entry, file))))
      : [];
  }

  public async reconcile(): Promise<void> {
    for (const name of this.pending()) {
      const writer = await this.lease(name, 'write');
      try {
        const runtime = await this.lease(name, 'runtime');
        try {
          this.recover(name);
        } finally {
          runtime.release();
        }
      } finally {
        writer.release();
      }
    }
  }

  public prepare(journal: PluginUpgradeJournal, code: Map<string, Buffer>, data: Map<string, Buffer>): void {
    const paths = this.paths(journal);
    this.artifacts.write(paths.candidate, code);
    this.artifacts.write(paths.migrated, data);
    this.require(this.artifacts.digest(this.artifacts.read(paths.candidate)) === journal.next.artifact &&
      this.artifacts.digest(this.artifacts.data(paths.migrated)) === journal.migratedSnapshot);
  }

  /** 目录与数据分别在各自卷内切换。中间任一步崩溃都保留完整的上一版。 */
  public replace(journal: PluginUpgradeJournal): void {
    const paths = this.paths(journal);
    const active = this.directory(journal.name);
    const data = this.data(journal.name);
    this.require(this.current(journal.name)?.id === journal.previous.id);
    this.verified(journal.name, journal.previous);
    this.verifyData(journal, paths.migrated);
    this.require(this.artifacts.digest(this.artifacts.read(paths.candidate)) === journal.next.artifact &&
      this.artifacts.digest(this.artifacts.read(active)) === journal.previous.artifact &&
      this.artifacts.digest(this.artifacts.data(data)) === journal.dataSnapshot && existsSync(data) === journal.hadData);
    renameSync(active, paths.previous);
    renameSync(paths.candidate, active);
    if (journal.hadData) renameSync(data, paths.backup);
    renameSync(paths.migrated, data);
  }

  public verifyData(journal: PluginUpgradeJournal, path = this.data(journal.name)): void {
    this.require(existsSync(path) && this.artifacts.digest(this.artifacts.data(path)) === journal.migratedSnapshot);
  }

  public grant(name: string, release: PluginRelease): void {
    const text = readFileSync(join(this.directory(name), PluginArtifacts.MANIFEST), 'utf8');
    this.require(this.artifacts.digest(this.artifacts.read(this.directory(name))) === release.artifact);
    this.require(this.trust.record(name, release.source, text, undefined, release.id).ok);
    this.verified(name, release);
    this.write(join(this.root, name, 'current.json'), release);
  }

  /** 已提交的只收尾。其余状态只恢复旧版，不重新运行迁移或候选。 */
  public recover(name: string): void {
    const path = join(this.root, Manifest.safeName(name), 'pending.json');
    const install = join(this.root, name, 'install.json');
    if (existsSync(join(this.root, name, 'remove.json'))) {
      this.require(!existsSync(path) && !existsSync(install));
      this.remove(name);
      return;
    }
    if (existsSync(install)) {
      this.require(!existsSync(path));
      this.recoverInstall(name, install);
    }
    if (!existsSync(path)) return;
    const record = this.read(path);
    this.require(PluginReleaseStore.JOURNAL(record));
    const journal = record as PluginUpgradeJournal;
    this.require(journal.name === name && journal.previous.id !== journal.next.id);
    const paths = this.paths(journal);
    // 写副本期间崩溃可能只留下部分文件。进入目录切换前这些私有文件可直接丢弃。
    if (journal.stage === 'directory' && existsSync(paths.migrated)) this.verifyData(journal, paths.migrated);
    if (journal.stage === 'committed') {
      this.artifacts.data(this.data(name));
      this.require(this.current(name)?.id === journal.next.id);
      this.verified(name, journal.next);
    } else if (journal.stage !== 'migration' && journal.stage !== 'stopping') {
      this.restore(journal);
    }
    rmSync(paths.candidate, { recursive: true, force: true });
    rmSync(paths.migrated, { recursive: true, force: true });
    rmSync(path);
  }

  private restore(journal: PluginUpgradeJournal): void {
    const { name, previous, next } = journal;
    const paths = this.paths(journal);
    const active = this.directory(name);
    const data = this.data(name);
    // directory 表示切换意图。两个候选均未换入时，只验证制品和信任；停机写入仍归旧版。
    if (journal.stage === 'directory' && !existsSync(paths.previous) && !existsSync(paths.backup) &&
        existsSync(paths.candidate) && existsSync(paths.migrated) && this.current(name)?.id === previous.id) {
      this.verified(name, previous);
      this.require(this.artifacts.digest(this.artifacts.read(paths.candidate)) === next.artifact);
      return;
    }
    const swapped = existsSync(paths.backup) || !journal.hadData;
    const activated = journal.stage === 'activation';
    if (swapped && !activated && !existsSync(paths.migrated)) this.verifyData(journal);
    const snapshot = existsSync(paths.backup) ? paths.backup : data;
    if (journal.hadData) {
      this.require(existsSync(snapshot) && this.artifacts.digest(this.artifacts.data(snapshot)) === journal.dataSnapshot);
    }
    const old = existsSync(paths.previous) ? paths.previous : active;
    const current = this.current(name);
    const bytes = this.artifacts.read(old);
    this.require((current?.id === previous.id || current?.id === next.id) &&
      this.artifacts.digest(bytes) === previous.artifact);
    const original = bytes.get(PluginArtifacts.MANIFEST)!.toString();
    const trust = this.trust.decide(name, original);
    if (trust.releaseId !== previous.id) {
      const path = existsSync(paths.candidate) ? paths.candidate : active;
      const proposed = this.artifacts.read(path);
      this.require(this.artifacts.digest(proposed) === next.artifact &&
        this.trust.decide(name, proposed.get(PluginArtifacts.MANIFEST)!.toString()).releaseId === next.id);
    }
    if (existsSync(active) && old !== active) {
      const replacement = this.artifacts.read(active);
      this.require(this.artifacts.digest(replacement) === next.artifact);
      renameSync(active, paths.candidate);
    }
    if (old !== active) renameSync(old, active);
    if (existsSync(paths.backup) || (!journal.hadData && existsSync(data))) {
      // 激活期间允许写受管数据。失败时把改写保留供核对，不覆盖旧快照。
      if (existsSync(data)) renameSync(data, activated ? paths.interrupted : paths.migrated);
      if (journal.hadData) renameSync(paths.backup, data);
    }
    this.require(this.artifacts.digest(this.artifacts.data(data)) === journal.dataSnapshot);
    this.grant(name, previous);
  }

  private candidate(release: PluginRelease): string {
    return join(dirname(this.options.pluginsDir), '.' + release.id + '.candidate');
  }

  private paths(journal: PluginUpgradeJournal) {
    const id = '.' + journal.next.id;
    const dir = dirname(this.options.pluginsDir);
    return {
      candidate: this.candidate(journal.next), previous: join(dir, id + '.previous'),
      interrupted: join(this.dataRoot, id + '.interrupted'),
      migrated: join(this.dataRoot, id + '.migrated'), backup: join(this.dataRoot, id + '.backup'),
    };
  }

  private read(path: string): unknown {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    this.require(Shape.isObject(value) && value['dataScope'] === this.dataScope);
    return value;
  }

  private require(ok: boolean): void {
    if (!ok) throw new AttestError(ErrorCode.VERIFICATION_FAILED, '插件制品、批准或恢复证据冲突，已隔离，请人工核对');
  }

  private write(path: string, value: PluginRelease | PluginUpgradeJournal): void {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = path + '.tmp';
    writeFileSync(tmp, JSON.stringify({ ...value, dataScope: this.dataScope }), { mode: 0o600, flush: true });
    renameSync(tmp, path);
  }
}
