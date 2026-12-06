/**
 * cov-200b / vault 残余缺口：EnvVault 的默认前缀、环境变量删除判定与 close 空实现。
 *
 * 判据口径：环境变量经 `KernelEnv.withSnapshot` 注入（不污染真实进程环境）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { EnvVault } from '../../../../src/kernel/adapters/vault/envVault.ts';

test('EnvVault：默认前缀派生环境变量键，删除判定覆盖覆盖值 / 环境变量 / 均无', async () => {
  const vault = new EnvVault();

  await KernelEnv.withSnapshot(
    { ...process.env, OMNIHARNESS_CRED_TOKEN: 'env-value' },
    async () => {
      assert.equal(await vault.getSecret('token'), 'env-value');
      assert.equal(await vault.hasSecret('token'), true);
      assert.equal(await vault.deleteSecret('token'), true);
      assert.equal(await vault.getSecret('token'), undefined);
      assert.equal(await vault.hasSecret('token'), false);
    },
  );

  await vault.setSecret('override', 'value');
  assert.equal(await vault.deleteSecret('override'), true);
  assert.equal(await vault.deleteSecret('absent'), false);

  await vault.close();
});
