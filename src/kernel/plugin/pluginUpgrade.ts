import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { API_VERSION } from '../../contracts/version.ts';
import type { PluginUpgradePreview } from '../../contracts/ports/plugin/pluginUpgradePreview.ts';
import type { PluginUpgradeApproval } from '../../contracts/ports/plugin/pluginUpgradeApproval.ts';
import type { AsyncFileLock } from '../util/api/locks.ts';
import type { PluginManager } from './pluginManager.ts';
import type { InstalledPluginLoader } from './installedPluginLoader.ts';
import type { PluginRegistryOptions } from './pluginRegistry/pluginRegistryOptions.ts';
import type { PluginReleaseStore } from './pluginReleaseStore.ts';
import type { PluginCandidate } from './pluginCandidate.ts';
import type { PluginUpgradeJournal } from './pluginUpgradeJournal.ts';
import { PluginTrustStore } from './pluginTrustStore.ts';
import { Manifest, type PluginManifest } from './manifest.ts';
import { Permission } from './permission.ts';

/** 准备阶段保持旧版可用，正式切换持有独占写锁直到提交或恢复完成。 */
export class PluginUpgrade {
  public constructor(
    private readonly store: PluginReleaseStore,
    private readonly loader: InstalledPluginLoader,
    private readonly options: PluginRegistryOptions,
  ) {}

  public preview(candidate: PluginCandidate, manager: PluginManager): PluginUpgradePreview {
    const { manifest, identity } = candidate;
    const name = manifest.name;
    const previous = this.store.current(name);
    if (!previous) throw new AttestError(ErrorCode.NOT_FOUND, '未找到已批准的安装记录，无法自动升级');
    this.store.verified(name, previous);
    const { version, source, entry, artifact, permissions, dataVersion, signature } = previous;
    const current = { version, source, entry, artifact, permissions, dataVersion, signature };
    const allowed = manager.permissions();
    const active = manager.inspect(name, manifest.contributions);
    if (manager.names().includes(name) && (active.releaseId !== previous.id || active.artifact !== artifact ||
        !Manifest.sameSet(active.permissions, permissions) || !manager.isStarted(name))) {
      throw new AttestError(ErrorCode.CONFLICT, '旧插件运行实例与批准身份不一致');
    }
    const policyDigest = PluginTrustStore.digestOf(JSON.stringify({
      policy: this.options.policyRef, allowed, strict: this.options.requireCompatibility,
      remoteAllowed: this.loader.remoteAllowed,
    }));
    const requested = identity.permissions;
    const preview = {
      name, current, candidate: identity, policyDigest,
      hostVersion: Manifest.HOST_VERSION, apiVersion: API_VERSION,
      compatibility: Manifest.compatibility(manifest, this.options.requireCompatibility),
      permissions: {
        added: requested.filter((key) => !permissions.includes(key)),
        removed: permissions.filter((key) => !requested.includes(key)),
        retained: permissions.filter((key) => requested.includes(key)),
        unknown: requested.filter((key) => !Permission.isPluginPermission(key)),
        denied: requested.filter((key) => !allowed.includes(key)),
      },
      runtime: {
        backend: identity.source === 'remote' ? 'worker' : 'host',
        remoteAllowed: this.loader.remoteAllowed, requiresRestart: false, contributions: manifest.contributions,
        tools: active.tools, rpc: active.rpc, conflicts: active.conflicts,
      },
      data: {
        scope: 'plugin-store',
        snapshot: this.store.artifacts.digest(this.store.artifacts.data(this.store.data(name))),
        recovery: this.recovery(dataVersion, manifest),
      },
    } as const;
    const digest = PluginTrustStore.digestOf(JSON.stringify([this.store.scope, previous.id, preview]));
    return { ...preview, digest, runtime: { ...preview.runtime, inFlight: active.inFlight } };
  }

  public async apply(candidate: PluginCandidate, manager: PluginManager, approval: PluginUpgradeApproval): Promise<PluginUpgradePreview> {
    const name = candidate.manifest.name;
    const writer = await this.store.lease(name, 'write');
    try {
      if (!manager.isStarted(name)) {
        const runtime = await this.store.lease(name, 'runtime');
        runtime.release();
      }
      if (this.store.pending().includes(name)) throw new AttestError(ErrorCode.CONFLICT, '上次升级尚未恢复');
      const preview = this.preview(candidate, manager);
      Manifest.check(candidate.manifest, this.options.requireCompatibility);
      manager.assertAllowed(candidate.manifest);
      this.validate(preview, approval);
      const migrated = this.migrate(candidate.manifest, preview);
      const journal: PluginUpgradeJournal = {
        migratedSnapshot: this.store.artifacts.digest(migrated),
        name, previous: this.store.current(name)!,
        next: { ...candidate.identity, id: randomUUID(), approvalDigest: preview.digest, policyDigest: preview.policyDigest },
        dataSnapshot: preview.data.snapshot, hadData: existsSync(this.store.data(name)), stage: 'migration',
      };
      await this.switch(journal, candidate, { manager, writer, approval, preview, migrated });
      return preview;
    } finally {
      writer.release();
    }
  }

  private validate(preview: PluginUpgradePreview, approval: PluginUpgradeApproval): void {
    if (preview.runtime.conflicts.length || preview.data.recovery === 'unsupported' ||
        (preview.runtime.backend === 'worker' && !preview.runtime.remoteAllowed)) {
      throw new AttestError(ErrorCode.CONFLICT, '插件能力冲突、执行后端不可用或数据无法自动恢复');
    }
    if (approval.digest !== preview.digest || !Number.isSafeInteger(approval.expiresAt) || approval.expiresAt <= Date.now() ||
        !Manifest.sameSet(preview.permissions.added, approval.approvedPermissions)) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, '插件升级批准失效或新增权限未经独立批准');
    }
  }

  private async switch(
    journal: PluginUpgradeJournal, candidate: PluginCandidate,
    context: {
      readonly manager: PluginManager; readonly writer: AsyncFileLock;
      readonly preview: PluginUpgradePreview; readonly approval: PluginUpgradeApproval;
      readonly migrated: Map<string, Buffer>;
    },
  ): Promise<void> {
    const { writer, manager, preview, approval } = context;
    const { name } = journal;
    const running = manager.isStarted(name);
    const stage = (intent: PluginUpgradeJournal['stage']): void => {
      writer.guard();
      this.store.save({ ...journal, stage: intent });
    };
    const activate = async (beforeReady?: () => void): Promise<void> => {
      await this.loader.load(manager, this.options.pluginsDir, {
        requireCompatibility: this.options.requireCompatibility === true,
        ...(beforeReady && { beforeReady }),
        writer, only: [name], workspaceRoot: this.options.workspaceRoot, trustHome: this.options.home,
      });
      if (!manager.isStarted(name)) throw new AttestError(ErrorCode.NOT_READY, '插件未完成启动');
    };
    let stopped = false;
    try {
      stage('migration');
      this.store.prepare(journal, candidate.files, context.migrated);
      stage('stopping');
      await manager.uninstall(name);
      stopped = true;
      stage('directory');
      this.validate(preview, approval);
      this.store.replace(journal);
      stage('trust');
      this.store.grant(name, journal.next);
      this.validate(preview, approval);
      this.store.verifyData(journal);
      stage('activation');
      await activate(() => this.validate(preview, approval));
      this.store.artifacts.data(this.store.data(name));
      this.store.verified(name, journal.next);
      this.validate(preview, approval);
      stage('committed');
    } catch (error) {
      writer.guard();
      if (manager.quarantined(name)) {
        throw new AttestError(ErrorCode.NOT_READY, '插件停止失败或超时，保留运行锁等待人工核对', { cause: error });
      }
      if (stopped) {
        await manager.uninstall(name);
        // 模块顶层执行也可能迟到，恢复前须确认装载器已交回租约。
        const idle = await this.store.lease(name, 'runtime');
        idle.release();
      }
      this.store.recover(name);
      if (stopped && running) {
        try {
          await activate();
        } catch (cause) {
          throw new AttestError(ErrorCode.NOT_READY, '旧插件恢复未完成，请人工核对授权及外部操作', { cause });
        }
      }
      throw error;
    }
    this.store.recover(name);
  }

  private recovery(version: string, manifest: PluginManifest): PluginUpgradePreview['data']['recovery'] {
    if (version === (manifest.dataVersion ?? 'legacy')) return 'unchanged';
    if (!manifest.dataVersion || manifest.migration?.from !== version) return 'unsupported';
    return manifest.migration.remove?.length ? 'backup' : 'reversible';
  }

  private migrate(manifest: PluginManifest, preview: PluginUpgradePreview): Map<string, Buffer> {
    const data = this.store.artifacts.data(this.store.data(manifest.name));
    if (preview.data.recovery === 'unchanged') return data;
    const migration = manifest.migration!;
    for (const [key, value] of Object.entries(migration.rename)) {
      const original = data.get(key + '.json');
      if (!original || data.has(value + '.json')) {
        throw new AttestError(ErrorCode.CONFLICT, '插件受管数据迁移失败，原数据未变');
      }
      data.set(value + '.json', original);
      data.delete(key + '.json');
    }
    for (const key of migration.remove ?? []) data.delete(key + '.json');
    return data;
  }
}
