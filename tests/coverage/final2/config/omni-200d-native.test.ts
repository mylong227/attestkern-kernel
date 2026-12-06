/**
 * 分域覆盖率收口（cov-200d）· native：定位器的残差分支付。
 *
 * 覆盖目标（`cov-rows9.csv` 中 native 域唯一缺口 `omniCliLocator`）：
 *  - `PATH` 环境变量缺席时按空 PATH 搜索（不抛）；
 *  - 环境变量 `OMNI_CLI_BIN` 指向真实文件时 `tryLocate`/`locate` 直接命中。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { OmniCliLocator } from '../../../../src/kernel/native/omniCliLocator.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'omni-cov-200d-native-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

test('OmniCliLocator：PATH 缺席时按空 PATH 搜索（不抛，结果由仓内产物决定）', () => {
  KernelEnv.withSnapshot({}, () => {
    const found = OmniCliLocator.tryLocate();
    assert.equal(found === undefined || typeof found === 'string', true);
  });
});

test('OmniCliLocator：OMNI_CLI_BIN 指向真实文件时直接命中', () => {
  const root = rootOf();
  const binary = join(root, 'omni-cli');
  writeFileSync(binary, 'stub', 'utf8');
  KernelEnv.withSnapshot({ OMNI_CLI_BIN: binary }, () => {
    assert.equal(OmniCliLocator.tryLocate(), binary);
    assert.equal(OmniCliLocator.locate(), binary);
  });
});
