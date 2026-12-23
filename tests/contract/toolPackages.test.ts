import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { FILE_WRITE_TOOL_NAMES, MUTATING_TOOL_NAMES, TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { AskApproval } from '../../src/kernel/adapters/approval/askApproval.ts';
import { PlanApproval } from '../../src/kernel/adapters/approval/planApproval.ts';
import { DEFAULT_CACHEABLE_TOOLS } from '../../src/kernel/adapters/tool/cachedToolPort.ts';
import { ToolScheduler } from '../../src/kernel/core/loop/toolScheduler.ts';
import { RegistryToolPort } from '../../src/kernel/adapters/tool/registryToolPort.ts';
import type { ToolPackage } from '../../src/kernel/adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../src/kernel/adapters/tool/toolPackageInstaller.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { WriteChecks } from '../../src/kernel/composition/tools/writeChecks.ts';

test('重复包在装饰和注册前拒绝，不同包的同名工具也不能相互覆盖', async () => {
  const registry = new RegistryToolPort();
  const installer = new ToolPackageInstaller(registry);
  const order: string[] = [];
  const pkg: ToolPackage = {
    id: 'echo',
    decorate: inner => { order.push('decorate'); return inner; },
    install: target => {
      order.push('install');
      target.register(
        { name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } },
        async call => ({ callId: call.id, ok: true, output: 'first' }),
      );
    },
  };
  const duplicate = (error: unknown): boolean => error instanceof AttestError && error.code === ErrorCode.ALREADY_EXISTS;
  assert.throws(() => installer.install([pkg, pkg]), duplicate);
  assert.deepEqual(order, []);
  assert.throws(() => installer.install([pkg, { ...pkg, id: 'second' }]), duplicate);
  assert.deepEqual(order, ['decorate', 'decorate', 'install', 'install']);
  assert.equal(registry.list().length, 1);
  const result = await registry.execute(
    { id: 'probe', name: 'echo', arguments: {} },
    { sessionId: 'test', workspaceRoot: process.cwd() },
  );
  assert.equal(result.output, 'first');
});

test('派生工具拿到包含后续装饰的执行端口，写源码依次执行、诊断、自验', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-package-'));
  try {
    const order: string[] = [];
    let child: ToolPort | undefined;
    const registry = new RegistryToolPort();
    const installer = new ToolPackageInstaller(registry);
    const port = installer.install([
      {
        id: 'child',
        install: (target, decorated) => {
          child = decorated;
          target.register({
            name: TOOL_NAMES.writeFile, description: '写入探针',
            parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } },
          }, async call => {
            order.push('write');
            return { callId: call.id, ok: true, output: 'written' };
          });
        },
      },
      WriteChecks.language({
        name: 'test-lsp',
        definition: async () => [],
        references: async () => [],
        hover: async () => undefined,
        shutdown: async () => undefined,
        diagnostics: async file => {
          order.push('diagnose');
          return { file, diagnostics: [], status: 'fresh' };
        },
      }, root),
      WriteChecks.verification(root, {
        policy: SelfVerifyPolicy.from({ command: 'npm test', cooldownMs: 0 }),
        runner: {
          run: async () => {
            order.push('verify');
            return { exitCode: 0, output: 'ok', timedOut: false };
          },
        },
      }),
    ]);
    assert.ok(child);
    assert.equal(child, port);
    assert.notEqual(port, registry);
    const result = await child.execute({
      id: 'write', name: TOOL_NAMES.writeFile, arguments: { path: 'a.ts', content: 'export const a = 1;' },
    }, { sessionId: 'child', workspaceRoot: root });
    assert.equal(result.ok, true);
    assert.deepEqual(order, ['write', 'diagnose', 'verify']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('计划内写入、只读缓存、外网审批、文件写入和串行屏障分别判定', async () => {
  const plan = new PlanApproval();
  const ask = new AskApproval();
  const request = (toolName: string) => ({ sessionId: 'axes', toolName, target: 'probe' });
  for (const name of [TOOL_NAMES.planWrite, TOOL_NAMES.planPresent]) {
    assert.equal(await plan.decide(request(name)), 'allow');
    assert.equal(DEFAULT_CACHEABLE_TOOLS.includes(name), false);
  }
  for (const name of [TOOL_NAMES.webSearch, TOOL_NAMES.webFetch]) {
    assert.equal(await plan.decide(request(name)), 'allow');
    assert.equal(await ask.decide(request(name)), 'deny');
  }
  assert.equal(await ask.decide(request(TOOL_NAMES.readFile)), 'allow');
  assert.equal(DEFAULT_CACHEABLE_TOOLS.includes(TOOL_NAMES.readFile), true);
  assert.equal(await plan.decide(request(TOOL_NAMES.writeFile)), 'deny');
  assert.equal(FILE_WRITE_TOOL_NAMES.has(TOOL_NAMES.writeFile), true);
  assert.equal(FILE_WRITE_TOOL_NAMES.has(TOOL_NAMES.scratchpad), false);
  assert.equal(MUTATING_TOOL_NAMES.has(TOOL_NAMES.scratchpad), true);

  const order: string[] = [];
  const names = [TOOL_NAMES.readFile, TOOL_NAMES.planWrite, TOOL_NAMES.scratchpad, TOOL_NAMES.grep];
  await new ToolScheduler().run(names.map(name => ({ id: name, name, arguments: {} })), async call => {
    order.push('start ' + call.name);
    await Promise.resolve();
    order.push('end ' + call.name);
    return { callId: call.id, ok: true };
  });
  assert.deepEqual(order, names.flatMap(name => ['start ' + name, 'end ' + name]));
});
