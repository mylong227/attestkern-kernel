/**
 * 语义召回配置判据（M61）：非法值拒绝、env 别名等价（显式 mode 恒优先）、
 * 哨兵 context 分区降档标记（requested && !active ⇒ SEMANTIC_RECALL_DEGRADED）、off 零构造。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';

import type { FileConfig } from '../../src/kernel/config/configFile.ts';
import type { AttestKernel } from '../../src/index.ts';
import type { KernelHealthSection } from '../../src/contracts/ports/composition/kernelHealth/kernelHealthSection.ts';
import { SemanticRecallConfigValidator } from '../../src/kernel/config/semanticRecallConfigValidator.ts';
import { EmbeddingStackAssembly } from '../../src/kernel/config/embeddingStackAssembly.ts';
import { KernelSentinel } from '../../src/kernel/bootstrap/kernelSentinel.ts';

const ENV_KEY = 'ATTESTKERN_SEMANTIC_RECALL';
const savedEnv = process.env[ENV_KEY];

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = savedEnv;
  }
});

/** 哨兵替身内核：只提供 context 分区探测所需的只读面（其余分区走 absent 路径）。 */
const fakeKernel = (semanticRecall: unknown, embedding: unknown): AttestKernel =>
  ({
    config: semanticRecall === undefined ? {} : { semanticRecall },
    runtime: { sandbox: { name: 'fake' }, embedding },
    receipts: undefined,
    telemetry: undefined,
    agent: { runningSessionIds: () => [] as readonly string[] },
  }) as unknown as AttestKernel;

const contextOf = (kernel: AttestKernel): KernelHealthSection =>
  new KernelSentinel({ kernel })
    .report()
    .sections.find((section) => section.name === 'context')!;

test('m61-semantic-recall-config: 非法值拒绝——未知键 / 坏枚举 / 非对象', () => {
  const asFile = (section: unknown): FileConfig => ({ semanticRecall: section }) as unknown as FileConfig;
  assert.match(
    SemanticRecallConfigValidator.validate(asFile({ mode: 'maybe' })) ?? '',
    /semanticRecall\.mode/,
  );
  assert.match(
    SemanticRecallConfigValidator.validate(asFile({ mode: 'on', stale: 1 })) ?? '',
    /未知配置项/,
  );
  assert.match(SemanticRecallConfigValidator.validate(asFile('on')) ?? '', /应为对象/);
  assert.equal(SemanticRecallConfigValidator.validate({} as FileConfig), undefined);
  assert.equal(SemanticRecallConfigValidator.validate(asFile({ mode: 'on' })), undefined);
});

test('m61-semantic-recall-config: env 别名等价——段缺省时 env=1 生效，显式 mode 恒优先', () => {
  // 出厂缺省 off：无配置无 env ⇒ 不请求。
  delete process.env[ENV_KEY];
  assert.equal(SemanticRecallConfigValidator.requested(undefined), false);
  // env 别名：段缺省 + env=1 ⇒ 请求（兼容旧口径）。
  process.env[ENV_KEY] = '1';
  assert.equal(SemanticRecallConfigValidator.requested(undefined), true);
  // 显式 mode 恒优先：显式 off 压过 env；显式 on 无需 env。
  assert.equal(SemanticRecallConfigValidator.requested({ mode: 'off' }), false);
  delete process.env[ENV_KEY];
  assert.equal(SemanticRecallConfigValidator.requested({ mode: 'on' }), true);
});

test('m61-semantic-recall-config: off 零构造——buildEmbeddingPort 不请求即 undefined', () => {
  delete process.env[ENV_KEY];
  assert.equal(EmbeddingStackAssembly.buildEmbeddingPort({ mode: 'off' }), undefined);
  assert.equal(EmbeddingStackAssembly.buildEmbeddingPort(undefined), undefined);
});

test('m61-semantic-recall-config: 降档标记——requested && !active ⇒ SEMANTIC_RECALL_DEGRADED', () => {
  // 请求了语义召回但嵌入端口缺席 ⇒ degraded + 问题码（不静默假装在位）。
  const degraded = contextOf(fakeKernel({ mode: 'on' }, undefined));
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.problems[0]?.code, 'SEMANTIC_RECALL_DEGRADED');
  // 没请求语义召回 ⇒ absent（absent ≠ degraded：能力未配置不是病）。
  const off = contextOf(fakeKernel(undefined, undefined));
  assert.equal(off.status, 'absent');
  assert.equal(off.problems.length, 0);
  // 请求且在位 ⇒ ok。
  const ok = contextOf(fakeKernel({ mode: 'on' }, { name: 'fake-embedding' }));
  assert.equal(ok.status, 'ok');
});
