/**
 * `ConfigFile` 嵌套 schema 判据：save 写语义段、load 展平、旧扁平文件仍可读。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ConfigFile } from '../../src/kernel/config/configFile.ts';

test('ConfigFile：save 写嵌套段，load 展平回 FileConfig', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-config-nested-'));
  const path = join(dir, 'attestkern.json');
  try {
    const file = new ConfigFile();
    file.save(path, { model: 'deepseek-flash', maxSteps: 12, approval: 'guardian' });
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(raw), ['model', 'approval', 'agent']);
    assert.deepEqual(raw['model'], { model: 'deepseek-flash' });
    assert.deepEqual(raw['agent'], { maxSteps: 12 });

    const loaded = file.load(path);
    assert.equal(loaded.model, 'deepseek-flash');
    assert.equal(loaded.maxSteps, 12);
    assert.equal(loaded.approval, 'guardian');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('模型重试配置可从旧文件读取并按 model 段保存，非法值仍拒绝', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-model-retry-'));
  const path = join(dir, 'attestkern.json');
  const file = new ConfigFile();
  const retry = { modelRetry: false, modelRetryMaxAttempts: 4, modelRetryBaseDelayMs: 200 };
  try {
    writeFileSync(path, JSON.stringify(retry), 'utf8');
    assert.deepEqual(file.load(path), retry);
    file.save(path, { ...retry, modelCircuitBreaker: false });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
      model: { ...retry, modelCircuitBreaker: false },
    });
    assert.deepEqual(file.load(path), { ...retry, modelCircuitBreaker: false });
    for (const [bad, field] of [
      [{ modelRetry: 1 }, /retryEnabled/],
      [{ modelRetryMaxAttempts: 0 }, /maxAttempts/],
      [{ modelRetryBaseDelayMs: 15_001 }, /maxDelayMs/],
    ] as const) {
      writeFileSync(path, JSON.stringify({ model: bad }), 'utf8');
      assert.throws(() => file.load(path), field);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigFile：旧扁平文件可读（迁移兼容）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-config-flat-'));
  const path = join(dir, 'attestkern.json');
  try {
    writeFileSync(path, JSON.stringify({ model: 'legacy', maxSteps: 2 }), 'utf8');
    const loaded = new ConfigFile().load(path);
    assert.equal(loaded.model, 'legacy');
    assert.equal(loaded.maxSteps, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
