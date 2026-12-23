import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

import {
  AttestError, AttestKernel, ErrorCode, MemoryStorage, PolicySandbox, RuleApproval, SilentEventPort,
} from '../../src/index.ts';
import type { ToolRegistryPort } from '../../src/contracts/ports/tool/toolRegistryPort.ts';
import { RegistryToolPort } from '../../src/kernel/adapters/tool/registryToolPort.ts';
import type { ToolPackage } from '../../src/kernel/adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../src/kernel/adapters/tool/toolPackageInstaller.ts';

/** 只读宿主提供的目录。工具包不申请免审批，也不自行决定是否放行。 */
class CatalogPackage implements ToolPackage {
  public readonly id = 'probe-catalog';
  public readonly toolName = 'probe_catalog_lookup';

  public constructor(private readonly lookup?: (sku: string) => Promise<string>) {}

  public install(registry: ToolRegistryPort): void {
    const lookup = this.lookup;
    if (typeof lookup !== 'function') {
      throw new AttestError(ErrorCode.CONFIG_ERROR, '目录工具包缺少查询端口');
    }
    registry.register({
      name: this.toolName,
      description: '按货号查询商品名称',
      parameters: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] },
    }, async call => ({
      callId: call.id,
      ok: true,
      output: await lookup(String(call.arguments['sku'])),
    }));
  }
}

test('扩展工具包拒绝缺依赖和重复注册，失败后同一注册表可重新安装', async () => {
  const registry = new RegistryToolPort();
  const installer = new ToolPackageInstaller(registry);
  assert.throws(() => installer.install([new CatalogPackage()]), { code: ErrorCode.CONFIG_ERROR });
  const queries: string[] = [];
  const catalog = new CatalogPackage(async sku => {
    queries.push(sku);
    return '蓝色铅笔';
  });
  assert.deepEqual(registry.list(), []);
  assert.throws(() => installer.install([catalog, catalog]), { code: ErrorCode.ALREADY_EXISTS });
  assert.deepEqual(registry.list(), []);
  const tools = installer.install([catalog]);
  assert.throws(() => installer.install([catalog]), { code: ErrorCode.ALREADY_EXISTS });
  assert.deepEqual(tools.list().map(tool => tool.name), [catalog.toolName]);
  const invalid = await tools.execute(
    { id: 'bad-sku', name: catalog.toolName, arguments: { sku: 42 } },
    { sessionId: 'catalog', workspaceRoot: process.cwd() },
  );
  assert.equal(invalid.ok, false);
  assert.match(invalid.error ?? '', /sku/u);
  assert.deepEqual(queries, []);
});

for (const decision of ['allow', 'deny'] as const) {
  test(`扩展工具包经过宿主审批（${decision}），调用和结果各记录一次`, async () => {
    const lookups: string[] = [];
    const catalog = new CatalogPackage(async sku => {
      lookups.push(sku);
      return '蓝色铅笔';
    });
    const tools = new ToolPackageInstaller(new RegistryToolPort()).install([catalog]);
    const call = { id: 'catalog-1', name: catalog.toolName, arguments: { sku: 'B-42' } };
    const storage = new MemoryStorage();
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'catalog-package-'));
    let requested = false;
    try {
      const kernel = await AttestKernel.create({
        workspaceRoot, storage, receipts: false, telemetry: false, maxSteps: 3,
        config: { tools, events: new SilentEventPort() },
        approvals: new RuleApproval({ rules: [{ toolName: catalog.toolName, decision }] }),
        sandbox: new PolicySandbox({ workspaceRoot }),
        model: {
          name: 'catalog-client',
          generate: async request => {
            if (requested) return { text: '查询结束' };
            assert.ok(request.tools.some(tool => tool.name === catalog.toolName));
            requested = true;
            return { toolCalls: [call] };
          },
        },
      });
      try {
        const { sessionId, finalText } = await kernel.runTask('查找货号 B-42');
        assert.equal(finalText, '查询结束');
        const events = await storage.load(sessionId);
        const pair = events.filter(event => event.type === 'tool_call' || event.type === 'tool_result');
        const outcome = decision === 'allow'
          ? { ok: true, output: '蓝色铅笔' }
          : { ok: false, error: expect.stringMatching(/审批|拒绝/u) };
        expect(pair).toMatchObject([
          { type: 'tool_call', payload: { callId: call.id } },
          { type: 'tool_result', payload: { callId: call.id, ...outcome } },
        ]);
        assert.deepEqual(lookups, decision === 'allow' ? ['B-42'] : []);
      } finally {
        await kernel.close();
      }
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
}
