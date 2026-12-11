/**
 * `networkEgress.mode='guard'` 真的安装 fetch 包装（2026-12-11 CR）。
 *
 * 现场缺陷：`Runtime` 在 guard 档只构造 `NetworkEgressGuard` 做校验就返回，
 * `wrapFetch` 全仓无调用点 ⇒ 进程内 fetch 完全不受白名单/私网约束。
 * 本判据要求：安装后 `globalThis.fetch` 变化且私网/元数据地址被拒；dispose 后还原；
 * 同进程第二个 guard 运行时 fail-closed 拒绝。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs'; 
import { tmpdir } from 'node:os'; 
import { join } from 'node:path'; 
import { test } from 'vitest'; 

import { ConfigFactory, MemoryStorage, MockModel, PolicySandbox, SilentEventPort } from '../../src/index.ts'; 
import { Runtime } from '../../src/kernel/composition/runtime.ts'; 

const guardedConfigOf = (workspaceRoot: string): ReturnType<typeof ConfigFactory.build> =>
  ConfigFactory.build({
    workspaceRoot,
    maxSteps: 2,
    model: new MockModel(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    sandbox: new PolicySandbox({ workspaceRoot, allowCommands: false }),
    ssrfPolicy: {
      networkEgress: { mode: 'guard', allowedHosts: ['example.com'], blockPrivateRanges: true },
    },
  });

test('guard 档：安装后进程内 fetch 受约束，dispose 后还原', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-egress-guard-'));
  const original = globalThis.fetch;
  try {
    const runtime = await Runtime.createRuntime(guardedConfigOf(workspaceRoot));
    try {
      assert.notEqual(globalThis.fetch, original, 'guard 档必须替换 globalThis.fetch');
      await assert.rejects(
        fetch('http://169.254.169.254/latest/meta-data/'),
        /egress|SSRF|拦截|私有/u,
        '云元数据地址必须被 guard 拒绝',
      );
    } finally {
      await runtime.dispose?.();
    }
    assert.equal(globalThis.fetch, original, 'dispose 必须还原原始 fetch');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('guard 档：同进程第二个 guard 运行时 fail-closed（无法保证还原顺序）', async () => {
  const firstRoot = mkdtempSync(join(tmpdir(), 'attestkern-egress-first-'));
  const secondRoot = mkdtempSync(join(tmpdir(), 'attestkern-egress-second-'));
  try {
    const first = await Runtime.createRuntime(guardedConfigOf(firstRoot));
    try {
      await assert.rejects(
        Runtime.createRuntime(guardedConfigOf(secondRoot)),
        /networkEgress=guard|guard 安装中/u,
      );
    } finally {
      await first.dispose?.();
    }
  } finally {
    rmSync(firstRoot, { recursive: true, force: true });
    rmSync(secondRoot, { recursive: true, force: true });
  }
});
