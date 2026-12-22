/**
 * 覆盖补测（wave6 / 配置解析小件）：
 *  - `CredentialResolver`：无 vault/环境优先/保险库回退/只填未设置项/空值跳过/读失败上抛；
 *  - `ModelShortcutResolver`：空串/未知厂商/缺密钥 fail-closed，设置 env 后可构造端口；
 *  - `SemanticRecallConfigValidator.requested` 的 env 别名；
 *  - `TaskComplexityClassifier` 的环境阈值覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CredentialResolver } from '../../../../src/kernel/config/credentialResolver.ts';
import { ModelShortcutResolver } from '../../../../src/kernel/bootstrap/modelShortcut/modelShortcutResolver.ts';
import { SemanticRecallConfigValidator } from '../../../../src/kernel/config/semanticRecallConfigValidator.ts';
import { TaskComplexityClassifier } from '../../../../src/kernel/core/planning/taskComplexityClassifier.ts';
import { runtimePolicyResolver } from '../../../../src/kernel/config/runtimePolicyResolver.ts';
import type { VaultPort } from '../../../../src/contracts/ports/memory/vault/vaultPort.ts';

test('CredentialResolver：无 vault 退化为纯环境；环境优先；保险库回退与只填未设置项', async () => {
  const bare = new CredentialResolver(undefined);
  assert.equal(bare.hasVault, false);
  assert.deepEqual(await bare.hydrateEnv(['X']), []);
  assert.equal(await bare.resolve('X'), undefined);

  process.env.ATTESTKERN_COV_CRED_ENV = 'from-env';
  try {
    const vault = {
      getSecret: async (name: string) => (name === 'ATTESTKERN_COV_CRED_ENV' ? 'from-vault' : name === 'ATTESTKERN_COV_CRED_FILL' ? 'filled' : name === 'ATTESTKERN_COV_CRED_EMPTY' ? '' : undefined),
    } as unknown as VaultPort;
    const resolver = new CredentialResolver(vault);
    assert.equal(resolver.hasVault, true);
    assert.equal(await resolver.resolve('ATTESTKERN_COV_CRED_ENV'), 'from-env');
    assert.equal(await resolver.resolve('ATTESTKERN_COV_CRED_FILL'), 'filled');
    const filled = await resolver.hydrateEnv(['ATTESTKERN_COV_CRED_ENV', 'ATTESTKERN_COV_CRED_FILL', 'ATTESTKERN_COV_CRED_EMPTY']);
    assert.deepEqual(filled, ['ATTESTKERN_COV_CRED_FILL']);
    assert.equal(process.env.ATTESTKERN_COV_CRED_FILL, 'filled');
  } finally {
    delete process.env.ATTESTKERN_COV_CRED_ENV;
    delete process.env.ATTESTKERN_COV_CRED_FILL;
    delete process.env.ATTESTKERN_COV_CRED_EMPTY;
  }

  const failing = new CredentialResolver({
    getSecret: async () => {
      throw new Error('vault 打不开');
    },
  } as unknown as VaultPort);
  await assert.rejects(failing.hydrateEnv(['ATTESTKERN_COV_CRED_MISSING']), /vault 打不开/u);
});

test('ModelShortcutResolver：空串/未知厂商/缺密钥 fail-closed；有 env 可构造端口', () => {
  assert.throws(() => ModelShortcutResolver.resolve('   '), /快捷串为空/u);
  assert.throws(() => ModelShortcutResolver.resolve('no-such-provider'), /不存在——可用厂商/u);

  const previous = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  try {
    assert.throws(() => ModelShortcutResolver.resolve('deepseek'), /DEEPSEEK_API_KEY/u);
    process.env.DEEPSEEK_API_KEY = 'test-key';
    const model = ModelShortcutResolver.resolve('deepseek:custom-model');
    assert.equal(typeof model.generate, 'function');
    const withOllama = ModelShortcutResolver.resolve('ollama:qwen3:8b');
    assert.equal(typeof withOllama.generate, 'function');
  } finally {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous;
  }
});

test('ModelShortcutResolver：预设适配器未登记 ⇒ fail-closed（不静默回落）', () => {
  assert.throws(
    () =>
      ModelShortcutResolver.resolve('broken-provider', [
        {
          id: 'broken-provider',
          label: 'Broken',
          adapter: 'not-registered-adapter',
          baseUrl: 'https://example.invalid',
          defaultModel: 'broken-model',
          needsKey: false,
        },
      ] as never),
    /providerPresets\[0\]\.adapter 应为/u,
  );
});

test('SemanticRecallConfigValidator.requested：显式 mode 优先于 env；env=1 作兼容别名', () => {
  const previous = process.env.ATTESTKERN_SEMANTIC_RECALL;
  try {
    delete process.env.ATTESTKERN_SEMANTIC_RECALL;
    assert.equal(SemanticRecallConfigValidator.requested({ mode: 'on' }), true);
    assert.equal(SemanticRecallConfigValidator.requested({ mode: 'off' }), false);
    process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
    assert.equal(SemanticRecallConfigValidator.requested(), true);
    assert.equal(SemanticRecallConfigValidator.requested({ mode: 'off' }), false, '显式 off 必须压过 env');
  } finally {
    if (previous === undefined) delete process.env.ATTESTKERN_SEMANTIC_RECALL;
    else process.env.ATTESTKERN_SEMANTIC_RECALL = previous;
  }
});

test('TaskComplexityClassifier：环境阈值覆盖 minChars/minActions（只降不臆造）', () => {
  const prevChars = process.env.ATTESTKERN_PLANNING_MIN_CHARS;
  const prevActions = process.env.ATTESTKERN_PLANNING_MIN_ACTIONS;
  try {
    process.env.ATTESTKERN_PLANNING_MIN_CHARS = '1';
    process.env.ATTESTKERN_PLANNING_MIN_ACTIONS = '1';
    // 阶段4-d-5：core 不再缺省读进程 env——每次评估显式注入当前进程快照。
    const shortText = TaskComplexityClassifier.assess('实现', {}, runtimePolicyResolver.resolve(process.env));
    assert.equal(shortText.complex, true, '阈值降到 1 后短任务也命中长文本信号');

    process.env.ATTESTKERN_PLANNING_MIN_ACTIONS = '99';
    const highActions = TaskComplexityClassifier.assess(
      '修改 src/a.ts 与 src/b.ts 的实现',
      {},
      runtimePolicyResolver.resolve(process.env),
    );
    assert.equal(highActions.score, 0, '动作词阈值抬高后多文件也不计分');
  } finally {
    if (prevChars === undefined) delete process.env.ATTESTKERN_PLANNING_MIN_CHARS;
    else process.env.ATTESTKERN_PLANNING_MIN_CHARS = prevChars;
    if (prevActions === undefined) delete process.env.ATTESTKERN_PLANNING_MIN_ACTIONS;
    else process.env.ATTESTKERN_PLANNING_MIN_ACTIONS = prevActions;
  }
});
