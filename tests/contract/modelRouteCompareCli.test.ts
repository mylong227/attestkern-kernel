/**
 * M75：多模型路由质量对照的 CLI 契约。
 *
 * 钉住对照面的可复现骨架（不是模型评测结论）：
 *  A. 六/七种策略全部跑到，每策略恰 12 次任务；健康度降级真的有回退失败；
 *  B. 成本/调用分布/质量是机读字段，least-cost 成本低于 premium 常驻；
 *  C. 真实档缺凭据/坏配置 fail-closed（退出码 2）。
 *
 * 注：UCB1 的奖励含真实延迟，调度抖动会让选择在少数任务间变化——用例只断言
 * 「至少用过两个档位」，不钉具体分布（这是自适应策略的语义，不是不确定性缺陷）。
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'vitest';

import { FakeOpenAiServer } from './support/fakeOpenAi.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/modelRouteCompare.ts');

/** 去掉模型凭据，保证「缺凭据」用例的环境语义。 */
const sanitizedEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ['DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) delete env[key];
  return env;
};

/** 跑 CLI，返回退出码与输出（不抛）。 */
const runCli = (
  args: readonly string[],
  env: NodeJS.ProcessEnv = sanitizedEnv(),
): { code: number; stderr: string; stdout: string } => {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stderr: '', stdout };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string; stdout?: string };
    return { code: failure.status ?? 1, stderr: failure.stderr ?? '', stdout: failure.stdout ?? '' };
  }
};

test('route:compare mock 档：七策略 × 12 任务，质量/成本/调用分布可机读', () => {  const dir = mkdtempSync(join(tmpdir(), 'attestkern-route-compare-'));
  try {
    const outPath = join(dir, 'receipt.json');
    const result = runCli(['--out', outPath]);
    assert.equal(result.code, 0, `mock 档应通过：${result.stderr}`);
    const receipt = JSON.parse(readFileSync(outPath, 'utf8')) as {
      schema: string;
      meta: { runMode: string; tasks: number; models: { model: string }[] };
      rows: {
        strategy: string;
        quality: number;
        correct: number;
        tasks: number;
        misses: string[];
        costUsd: number;
        failures: number;
        callsByModel: Record<string, number>;
      }[];
    };
    assert.equal(receipt.schema, 'attestkern-route-compare/v1');
    assert.equal(receipt.meta.runMode, 'mock');
    assert.equal(receipt.meta.tasks, 12);
    assert.equal(receipt.rows.length, 7);
    assert.deepEqual(
      receipt.rows.map((row) => row.strategy),
      ['round-robin', 'least-cost', 'by-task', 'by-context', 'by-role', 'ucb1', 'health-fallback'],
    );
    for (const row of receipt.rows) {
      assert.equal(row.tasks, 12);
      assert.ok(row.quality >= 0 && row.quality <= 1);
      assert.ok(row.costUsd >= 0);
      // 逐题明细与聚合口径必须自洽（2026-11-15：加 misses 后钉住这条不变量）。
      assert.equal(row.misses.length, row.tasks - row.correct, `${row.strategy} 的 misses 与 correct 不自洽`);
      const totalCalls = Object.values(row.callsByModel).reduce((sum, count) => sum + count, 0);
      if (row.strategy === 'health-fallback') {
        assert.ok(totalCalls >= 12, '健康度降级至少每任务一次尝试（回退会追加调用）');
      } else {
        assert.equal(totalCalls, 12, `${row.strategy} 每次任务只应路由一次`);
      }
    }
    const byStrategy = new Map(receipt.rows.map((row) => [row.strategy, row]));
    assert.ok(
      (byStrategy.get('health-fallback')?.failures ?? 0) > 0,
      '健康度降级必须真的发生回退失败',
    );
    assert.ok(
      (byStrategy.get('least-cost')?.costUsd ?? Infinity) <
        (byStrategy.get('round-robin')?.costUsd ?? 0),
      'least-cost 总成本应低于轮询（否则价格表/计量没生效）',
    );
    assert.ok(
      Object.keys(byStrategy.get('ucb1')?.callsByModel ?? {}).filter(
        (model) => (byStrategy.get('ucb1')?.callsByModel[model] ?? 0) > 0,
      ).length >= 2,
      'UCB1 应至少探索过两个档位',
    );
    assert.equal(readFileSync(outPath, 'utf8').includes('apiKey'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 异步跑 CLI（假端点与测试同进程时，execFileSync 会阻塞事件循环）。 */
const runCliAsync = async (
  args: readonly string[],
  env: NodeJS.ProcessEnv = sanitizedEnv(),
): Promise<{ code: number; stderr: string; stdout: string }> => {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env,
      timeout: 60_000,
    });
    return { code: 0, stderr, stdout };
  } catch (error) {
    const failure = error as { code?: number; stderr?: string; stdout?: string };
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stderr: failure.stderr ?? '',
      stdout: failure.stdout ?? '',
    };
  }
};

test('route:compare 真实档：每条 entry 覆盖端点，七策略全跑通', async () => {
  const fake = await FakeOpenAiServer.start();
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-route-real-'));
  try {
    const configPath = join(dir, 'real.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        entries: [
          {
            provider: 'ollama',
            model: 'fake-a',
            baseUrl: fake.baseUrl,
            pricing: { inputPer1M: 0.1, outputPer1M: 0.2 },
            maxContextTokens: 8_000,
          },
          {
            provider: 'ollama',
            model: 'fake-b',
            baseUrl: fake.baseUrl,
            pricing: { inputPer1M: 0.5, outputPer1M: 1.5 },
            maxContextTokens: 32_000,
          },
        ],
      }),
      'utf8',
    );
    const outPath = join(dir, 'real-out.json');
    const result = await runCliAsync(['--real-config', configPath, '--out', outPath]);
    assert.equal(result.code, 0, `真实档假端点应通过：${result.stderr}`);
    const receipt = JSON.parse(readFileSync(outPath, 'utf8')) as {
      meta: { runMode: string; models: { model: string; baseUrl: string }[] };
      rows: { strategy: string; quality: number; costUsd: number; callsByModel: Record<string, number> }[];
    };
    assert.equal(receipt.meta.runMode, 'real');
    assert.equal(receipt.meta.models.length, 2);
    assert.equal(receipt.meta.models[0]?.baseUrl, fake.baseUrl);
    assert.equal(receipt.meta.models[0]?.model, 'fake-a');
    assert.equal(receipt.rows.length, 7);
    for (const row of receipt.rows) {
      // 假端点不知道任务的可判分答案（2026-11-14 任务池重建后不再回 ANSWER-i），
      // 因此这里只钉真实档机制：七策略都跑、按 usage 记成本、每任务恰一次调用。
      assert.ok(row.quality >= 0 && row.quality <= 1, `${row.strategy} 质量应在 [0,1]`);
      assert.ok(row.costUsd > 0, `${row.strategy} 应按 usage 记成本`);
      assert.equal(
        Object.values(row.callsByModel).reduce((sum, count) => sum + count, 0),
        12,
        `${row.strategy} 每次任务一次调用`,
      );
    }
  } finally {
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('route:compare 真实档：缺凭据 / 坏配置 fail-closed（退出码 2）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-route-real-'));
  try {
    const missingKey = join(dir, 'real.json');
    writeFileSync(
      missingKey,
      JSON.stringify({ entries: [{ provider: 'deepseek' }] }),
      'utf8',
    );
    const noKey = runCli(['--real-config', missingKey]);
    assert.equal(noKey.code, 2);
    assert.match(noKey.stderr, /MODEL_API_KEY_MISSING/u);

    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{not-json', 'utf8');
    const bad = runCli(['--real-config', broken]);
    assert.equal(bad.code, 2);
    assert.equal(bad.stdout.includes('| round-robin |'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
