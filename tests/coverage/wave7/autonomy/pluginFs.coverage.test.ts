/**
 * wave7 补测 · 插件打包器的文件系统容错（`PluginBundler.resolveKey` 的 chmod 失败分支）。
 *
 * Windows 上 chmod 基本不失败，故本文件把 `node:fs.chmodSync` 换成可编程桩，
 * 只钉住「权限设置失败不致命、密钥仍可用」这一条；其余 fs 调用全部透传真实实现。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

const chmodState = vi.hoisted(() => ({ fail: false }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    chmodSync: (path: string, mode: number): void => {
      if (chmodState.fail) throw Object.assign(new Error('EPERM: chmod not permitted'), { code: 'EPERM' });
      actual.chmodSync(path, mode);
    },
  };
});

import { PluginBundler } from '../../../../src/kernel/plugin/pluginBundler.ts';
import type { PluginRegistry } from '../../../../src/kernel/plugin/pluginRegistry.ts';

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test('PluginBundler：chmod 失败时仍返回可用 HMAC 密钥（权限设置不致命）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  const keyFile = join(root, 'hmac.key');
  chmodState.fail = true;
  try {
    const packed = await PluginBundler.packBundle({
      workspaceDir: root,
      profile: { name: 'chmod-case', plugins: [] },
      registry: { get: async () => undefined } as unknown as PluginRegistry,
      pluginsDir: join(root, 'plugins'),
      keyFile,
    });
    assert.equal(typeof packed.manifest.signature, 'string');
    assert.ok((packed.manifest.signature ?? '').length > 0);
  } finally {
    chmodState.fail = false;
  }
});
