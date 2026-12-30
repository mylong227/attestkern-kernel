import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginManifest } from '../../src/contracts/ports/plugin/pluginManifest.ts';
import type { PluginUpgradePreview } from '../../src/contracts/ports/plugin/pluginUpgradePreview.ts';
import { RegistryToolPort } from '../../src/kernel/adapters/tool/registryToolPort.ts';
import { Container } from '../../src/kernel/composition/container.ts';
import { InstalledPluginLoader } from '../../src/kernel/plugin/installedPluginLoader.ts';
import { pluginFiles } from '../../src/kernel/plugin/pluginFiles.ts';
import { pluginHost } from '../../src/kernel/plugin/pluginHost.ts';
import { PluginManager } from '../../src/kernel/plugin/pluginManager.ts';
import { PermissionGate } from '../../src/kernel/plugin/permissionGate.ts';
import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginReleaseStore } from '../../src/kernel/plugin/pluginReleaseStore.ts';

/** 只读代码、受管数据和信任记录分属不同路径，导入次数从宿主边界观察。 */
export class PluginUpgradeFixture {
  public readonly root = mkdtempSync(join(tmpdir(), 'upgrade-'));
  public readonly home = join(this.root, 'home');
  public readonly workspaceRoot = join(this.root, 'workspace');
  public readonly pluginsDir = join(this.workspaceRoot, '.attestkern', 'plugins');
  public readonly options = { pluginsDir: this.pluginsDir, home: this.home, workspaceRoot: this.workspaceRoot };
  public readonly data = join(this.workspaceRoot, '.attestkern', 'plugin-store', 'demo');
  public readonly source = join(this.root, 'source');
  public readonly store = new PluginReleaseStore(this.options);
  public readonly imports: string[] = [];
  public readonly workers: string[] = [];
  public readonly loader = new InstalledPluginLoader(false, pluginFiles, {
    trustStore: pluginHost.trustStore.bind(pluginHost),
    importPlugin: async (path) => {
      this.imports.push(path);
      return pluginHost.importPlugin(path);
    },
    createWorker: (options) => {
      this.workers.push(options.name);
      return { meta: { name: options.name }, apply: () => undefined };
    },
  });

  public readonly registry = new PluginRegistry({
    ...this.options,
    sources: [{
      kind: 'local', search: async () => [],
      get: async (name) => {
        const path = join(this.source, name);
        return {
          manifest: JSON.parse(readFileSync(join(path, 'attestkern.plugin.json'), 'utf8')) as PluginManifest,
          source: this.origin, installFrom: { kind: 'path', path },
        };
      },
    }],
  }, this.loader);

  public origin: 'remote' | 'local' = 'local';
  public readonly tools = new RegistryToolPort();
  private readonly instances: PluginManager[] = [];
  public readonly manager = this.createManager();

  public constructor() {
    mkdirSync(this.data, { recursive: true });
    writeFileSync(join(this.data, 'old.json'), '{"visits":3}');
  }

  public createManager(gate = PermissionGate.allowAll()): PluginManager {
    const container = new Container();
    container.register('port.tools', this.tools);
    const manager = new PluginManager(container, gate);
    this.instances.push(manager);
    return manager;
  }

  public write(fields: Partial<PluginManifest> = {}, code = '', meta = ''): void {
    const manifest = { name: 'demo', version: '1', ...fields };
    const path = join(this.source, manifest.name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'attestkern.plugin.json'), JSON.stringify(manifest));
    const permissions = manifest.permissions ?? [];
    const tool = manifest.name + '_tool';
    const rpc = permissions.includes('rpc.register')
      ? `ctx.registerRpc('${manifest.name}.read', async () => '${manifest.version}');` : '';
    writeFileSync(join(path, 'index.js'), `export default {
      meta: { name: '${manifest.name}', version: '${manifest.version}', permissions: ${JSON.stringify(permissions)}, ${meta} },
      apply(ctx) {
        const port = ctx.services.get('port.tools');
        port.register({ name: '${tool}', description: '${manifest.version}', parameters: {type:'object'} },
          async call => ({callId: call.id, ok: true}));
        ${rpc}
      },
      ${code}
    };`);
  }

  public async start(fields: Partial<PluginManifest> = {}, code = ''): Promise<void> {
    this.write(fields, code);
    await this.registry.install('demo', this.manager);
    assert.deepEqual(await this.load(), ['demo']);
    assert.equal(this.manager.isStarted('demo'), true);
  }

  public load(manager = this.manager): Promise<string[]> {
    return this.loader.load(manager, this.pluginsDir, { trustHome: this.home, workspaceRoot: this.workspaceRoot });
  }

  public preview(manager = this.manager): Promise<PluginUpgradePreview> {
    return this.registry.previewUpgrade('demo', manager);
  }

  public approve(preview: PluginUpgradePreview) {
    return { digest: preview.digest, approvedPermissions: preview.permissions.added, expiresAt: Date.now() + 60_000 };
  }

  public async dispose(): Promise<void> {
    for (const manager of this.instances) await manager.disposeAll();
    rmSync(this.root, { recursive: true, force: true });
  }
}
