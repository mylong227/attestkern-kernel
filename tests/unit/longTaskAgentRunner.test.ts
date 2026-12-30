/**
 * `LongTaskAgentRunner` 判据（2026-11-15，R9/M77）：长任务端到端跑批的编排语义。
 *
 * 用假 runner（不调模型）钉住四件事：验收/期望文件决定 ok；失败模式拆解计数正确；
 * k 次重复与 pass@1 口径一致；agent 抛错/超时不被读成成功。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { longTaskAgentRunner } from '../../src/kernel/eval/longTaskAgentRunner.ts';
import type { LongTaskSpec } from '../../src/kernel/eval/longTaskCatalog/longTaskSpec.ts';

/** 夹具：一个 fixture 仓库 + 一个验证器（检查 out/ok.txt）。 */
const fixtureRoot = (): { root: string; tasksDir: string; spec: LongTaskSpec } => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-longtask-agent-'));
  const tasksDir = join(root, 'tasks');
  const repoDir = join(tasksDir, 'fixtures', 'r');
  const verifierDir = join(tasksDir, 'verifiers');
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(verifierDir, { recursive: true });
  writeFileSync(join(repoDir, 'README.md'), 'fixture\n', 'utf8');
  writeFileSync(
    join(verifierDir, 't.mjs'),
    "import { existsSync } from 'node:fs';\nif (!existsSync('out/ok.txt')) throw new Error('missing out/ok.txt');\nconsole.log('ok');\n",
    'utf8',
  );
  return {
    root,
    tasksDir,
    spec: {
      id: 't',
      prompt: 'write out/ok.txt',
      repo: 'r',
      verifyCommand: 'node verify.mjs',
      expectedFiles: ['out/ok.txt'],
      // R15：verify 预算 5s→30s——全量并行负载下 node 启动+IO 即可越界（负载性假红）；
      // timeout 判定分支走独立 agent stub（timedOut:true），不受此值影响。
      timeoutMs: 30_000,
      maxTokens: 1_000,
      tier: 'L1',
    },
  };
};

test('LongTaskAgentRunner：通过/失败/异常/超时的判定与失败拆解', { timeout: 60_000 }, async () => {
  const { root, tasksDir, spec } = fixtureRoot();
  try {
    const passing = await longTaskAgentRunner.run({
      specs: [spec],
      tasksDir,
      rootDir: join(root, 'runs'),
      agent: async (input) => {
        mkdirSync(join(input.workspaceRoot, 'out'), { recursive: true });
        writeFileSync(join(input.workspaceRoot, 'out', 'ok.txt'), 'ok');
        return { exitCode: 0, timedOut: false, tokens: 10, wallMs: 5, transcript: 'done', steps: 2,
          usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10, cachedPromptTokens: 5 } };
      },
    });
    assert.equal(passing.aggregate.passAt1, 1);
    assert.equal(passing.breakdown.failed, 0);
    assert.equal(passing.tasks[0]?.runs[0]?.tokens, 10);
    assert.equal(passing.tasks[0]?.summary.passAt1, 1, '任务级结算随报告返回');
    assert.deepEqual(passing.tasks[0]?.runs[0]?.usage, { promptTokens: 7, completionTokens: 3, totalTokens: 10, cachedPromptTokens: 5 },
      '用量拆分（prompt / cached / completion）应原样落到运行记录');

    let seenBudget = 0;
    const overridden = await longTaskAgentRunner.run({
      specs: [spec],
      tasksDir,
      rootDir: join(root, 'runs'),
      maxTokensOverride: 1_234,
      agent: async (input) => {
        seenBudget = input.maxTokens;
        mkdirSync(join(input.workspaceRoot, 'out'), { recursive: true });
        writeFileSync(join(input.workspaceRoot, 'out', 'ok.txt'), 'ok');
        return { exitCode: 0, timedOut: false, tokens: 1, wallMs: 1, transcript: 'ok' };
      },
    });
    assert.equal(seenBudget, 1_234, '预算覆盖应传给 agent');
    assert.equal(overridden.aggregate.passAt1, 1);

    const missing = await longTaskAgentRunner.run({
      specs: [spec],
      tasksDir,
      rootDir: join(root, 'runs'),
      agent: async () => ({ exitCode: 0, timedOut: false, tokens: 7, wallMs: 5, transcript: 'did nothing' }),
    });
    assert.equal(missing.aggregate.passAt1, 0);
    assert.equal(missing.breakdown.verifyFailed, 1, '验收失败应计入 verifyFailed');
    assert.equal(missing.breakdown.missingFiles, 1, '缺期望文件应计入 missingFiles');
    assert.equal('usage' in (missing.tasks[0]?.runs[0] ?? {}), false, 'agent 没给用量拆分时记录不带该字段（不臆造）');

    // 预算/限制导致的非零退出不再否定「机械验收已通过」：成功看验收 + 产物，成本信号单列。
    const overBudget = await longTaskAgentRunner.run({
      specs: [spec],
      tasksDir,
      rootDir: join(root, 'runs'),
      agent: async (input) => {
        mkdirSync(join(input.workspaceRoot, 'out'), { recursive: true });
        writeFileSync(join(input.workspaceRoot, 'out', 'ok.txt'), 'ok');
        return { exitCode: 1, timedOut: false, tokens: 99, wallMs: 5, transcript: 'budget cut', steps: 6 };
      },
    });
    assert.equal(overBudget.aggregate.passAt1, 1, '验收通过 + 产物在位 = 成功');
    assert.equal(overBudget.breakdown.nonzeroExit, 1, '预算/异常信号仍单列');

    const thrown = await longTaskAgentRunner.run({
      specs: [spec],
      tasksDir,
      rootDir: join(root, 'runs'),
      agent: async () => {
        throw new Error('boom');
      },
    });
    assert.equal(thrown.breakdown.nonzeroExit, 1, 'agent 抛错按非零退出计');

    const timedOut = await longTaskAgentRunner.run({
      specs: [spec],
      tasksDir,
      rootDir: join(root, 'runs'),
      k: 2,
      agent: async () => ({
        exitCode: null, timedOut: true, tokens: 0, wallMs: 5, transcript: 'timeout', stopReason: 'wall-time-limit',
      }),
    });
    assert.equal(timedOut.aggregate.runs, 2, 'k=2 应跑两次');
    assert.equal(timedOut.aggregate.passAt1, 0);
    assert.equal(timedOut.breakdown.timedOut, 2);
    assert.deepEqual(timedOut.tasks[0]?.runs.map(run => run.stopReason), ['wall-time-limit', 'wall-time-limit']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('LongTaskAgentRunner：tiers 按难度分桶聚合（R5 P2-4 补）', async () => {
  const { root, tasksDir, spec } = fixtureRoot();
  try {
    const l2Spec = { ...spec, tier: 'L2' as const };  // 同 id 复用同一验证器（分桶只看 tier）
    const passingAgent = async (input: { workspaceRoot: string }) => {
      const { mkdirSync, writeFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      mkdirSync(join(input.workspaceRoot, 'out'), { recursive: true });
      writeFileSync(join(input.workspaceRoot, 'out', 'ok.txt'), 'ok');
      return { exitCode: 0, timedOut: false, tokens: 10, wallMs: 5, transcript: 'done', steps: 1 };
    };
    const report = await longTaskAgentRunner.run({
      specs: [spec, l2Spec],
      tasksDir,
      rootDir: join(root, 'runs'),
      agent: passingAgent,
    });
    assert.equal(report.tiers.L1?.tasks, 1);
    assert.equal(report.tiers.L2?.tasks, 1);
    assert.equal(report.tiers.L1?.passAt1, 1);
    assert.equal(report.tiers.L2?.passAt1, 1);
    assert.equal(report.aggregate.tasks, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
