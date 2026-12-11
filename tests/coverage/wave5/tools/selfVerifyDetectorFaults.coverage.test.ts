/**
 * 覆盖补测（故障注入）：`SelfVerifyCommandDetector.detect` 的「单条规则抛错不拖垮其余规则」。
 *
 * 规则体内部已各自 fail-soft；只有 **`existsSync` 本身抛错**（权限/路径异常）才会走到
 * detect 的 catch。这里用 `vi.mock('node:fs')` 让 Cargo.toml 探测抛错，其余规则保持真实。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: Parameters<typeof actual.existsSync>[0]): boolean => {
      if (String(path).endsWith('Cargo.toml')) throw new Error('EACCES: 模拟探测失败');
      return actual.existsSync(path);
    },
  };
});

const { SelfVerifyCommandDetector } = await import(
  '../../../../src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts'
);

test('单条规则抛错 ⇒ 被吞掉并继续下探（最终无证据时 undefined）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-detect-fault-'));
  try {
    // npm 规则：package.json 不是合法 JSON ⇒ 规则不命中。
    await writeFile(join(root, 'package.json'), '{ not json', 'utf8');
    assert.equal(SelfVerifyCommandDetector.detect(root), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
