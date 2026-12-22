/**
 * 覆盖补测：`src/kernel/evolution/verifiableReward.ts`（可验证奖励）与
 * `src/kernel/evolution/bootstrap.ts`（种子化 bootstrap 重采样）。
 *
 * verifiableReward 既有判据只走「命令绿/红」两条主干；这里补的是**判据来源的每条边缘**：
 *  - 命令缺失 / eval 运行器空集 / 运行器抛错 / 奖励函数本身抛错 ⇒ 一律 0（fail-closed）；
 *  - 代码级奖励的四类「未能验证」：无命令、临时文件写入失败、沙箱拒绝（有/无原因）、
 *    spawn 异常（空命令让 `spawn` 同步抛 ⇒ Promise 拒绝）；
 *  - 真实 `node --check` 语法校验的绿/红两条结果，及自定义占位符与扩展名；
 *  - 默认 `PolicySandbox` 策略地板对危险命令的拒绝。
 *
 * bootstrap 是纯函数：空样本、分位比例夹取、rounds 下限、同种子可复现。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { VerifiableReward } from '../../../../src/kernel/evolution/verifiableReward.ts';
import { Bootstrap, DEFAULT_BOOTSTRAP_SEED } from '../../../../src/kernel/evolution/bootstrap.ts';
import type { Candidate } from '../../../../src/contracts/ports/runtime/evolution.ts';
import type { CodeCandidate } from '../../../../src/kernel/evolution/rlvrLoop.ts';
import type { SandboxDecision } from '../../../../src/contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';

const candidateOf = (source: string, meta: Readonly<Record<string, unknown>> = {}): Candidate => ({
  skill: { name: `s-${source}`, description: 'stub', instructions: 'ins' },
  source,
  meta,
});

const codeOf = (id: string, code: string): CodeCandidate => ({ id, code });

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-s-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 注入式沙箱桩：按给定裁决返回。 */
const sandboxOf = (decision: SandboxDecision): SandboxPort => ({
  name: 'stub-sandbox',
  check: async () => decision,
});

test('verifiableRewardFromCommand：退出 0 → 1、非 0 → 0、命令缺失 → 0', async () => {
  const reward = VerifiableReward.verifiableRewardFromCommand(
    (candidate) => candidate.meta?.['cmd'] as string | undefined,
    () => process.cwd(),
  );
  assert.equal(await reward(candidateOf('green', { cmd: 'node -e "process.exit(0)"' })), 1);
  assert.equal(await reward(candidateOf('red', { cmd: 'node -e "process.exit(3)"' })), 0);
  assert.equal(await reward(candidateOf('none')), 0, '命令缺失必须 fail-closed 为 0');
});

test('verifiableRewardFromCommand：不给 cwdFor 时继承进程 cwd', async () => {
  const reward = VerifiableReward.verifiableRewardFromCommand(
    () => 'node -e "process.exit(0)"',
  );
  assert.equal(await reward(candidateOf('no-cwd')), 1);
});

test('verifiableRewardFromCommand：spawn 同步抛错 ⇒ fail-closed 为 0', async () => {
  // 空命令不命中任何危险规则，但 `spawn('')` 同步抛错 ⇒ AsyncChildProcess 的 Promise 拒绝。
  const reward = VerifiableReward.verifiableRewardFromCommand(() => '');
  assert.equal(await reward(candidateOf('empty-command')), 0);
});

test('verifiableRewardFromEvalRunner：通过率、空集与抛错三条路径', async () => {
  const passing = VerifiableReward.verifiableRewardFromEvalRunner(async () => ({
    passed: 3,
    total: 4,
  }));
  assert.equal(await passing(candidateOf('a')), 0.75);

  const empty = VerifiableReward.verifiableRewardFromEvalRunner(async () => ({
    passed: 0,
    total: 0,
  }));
  assert.equal(await empty(candidateOf('b')), 0);

  const broken = VerifiableReward.verifiableRewardFromEvalRunner(async () => {
    throw new Error('suite 崩了');
  });
  assert.equal(await broken(candidateOf('c')), 0, '运行器抛错必须 fail-closed');
});

test('benchmarkFromVerifiableReward：正常透传，奖励抛错 → 0', async () => {
  const benchmark = VerifiableReward.benchmarkFromVerifiableReward(async () => 0.8);
  assert.equal(await benchmark(candidateOf('a')), 0.8);

  const broken = VerifiableReward.benchmarkFromVerifiableReward(async () => {
    throw new Error('boom');
  });
  assert.equal(await broken(candidateOf('b')), 0);
});

test('createVerifiableGate：可验证奖励达标即晋升，未达标即隔离', async () => {
  const reward = VerifiableReward.verifiableRewardFromEvalRunner(async (candidate) => ({
    passed: candidate.source === 'ok' ? 1 : 0,
    total: 1,
  }));
  const gate = VerifiableReward.createVerifiableGate(reward, { minGain: 0.05, baseline: 0 });
  assert.equal((await gate.evaluate(candidateOf('ok'))).promoted, true);
  assert.equal((await gate.evaluate(candidateOf('bad'))).promoted, false);
});

test('verifiableVerdictForCode：命令缺失 / 自定义占位符 / 默认 .ts 扩展名', async () => {
  const missing = VerifiableReward.verifiableVerdictForCode(() => undefined);
  assert.deepEqual(await missing(codeOf('c0', 'x')), {
    reward: 0,
    verifiable: false,
    reason: 'unverifiable:no-command',
  });

  const workdir = workspace();
  // 自定义占位符 + 自定义扩展名：`node --check` 对合法 JS 退出 0。
  const custom = VerifiableReward.verifiableVerdictForCode(
    () => 'node --check "%%FILE%%"',
    {
      codeFileToken: '%%FILE%%',
      codeFileExtension: '.js',
      cwdFor: () => workdir,
    },
  );
  const pass = await custom(codeOf('c1', 'const answer = 42;\n'));
  assert.equal(pass.reward, 1);
  assert.equal(pass.verifiable, true);
  assert.equal(pass.reason, 'verified-pass');

  const fail = await custom(codeOf('c2', 'const = ;\n'));
  assert.equal(fail.reward, 0);
  assert.equal(fail.verifiable, true, '真判负也是「验证过」');
  assert.equal(fail.reason, 'verified-fail');

  // 默认 `.ts` 扩展名同样可跑（写的是 JS 兼容语法，`node --check` 只做语法检查）。
  const typed = VerifiableReward.verifiableVerdictForCode(() => 'node --check %CODE_FILE%');
  const typedPass = await typed(codeOf('c3', 'const answer = 42;\n'));
  assert.equal(typedPass.reason, 'verified-pass');
});

test('verifiableVerdictForCode：临时文件写入失败 ⇒ write-error（且清理半写文件）', async () => {
  const verdictFor = VerifiableReward.verifiableVerdictForCode(() => 'node --check %CODE_FILE%');
  const exploding: CodeCandidate = {
    id: 'boom',
    get code(): string {
      throw new Error('候选代码读取失败');
    },
  };
  const verdict = await verdictFor(exploding);
  assert.equal(verdict.reward, 0);
  assert.equal(verdict.verifiable, false);
  assert.match(verdict.reason, /^unverifiable:write-error:/u);
});

test('verifiableVerdictForCode：注入沙箱拒绝（有原因 / 无原因）⇒ sandbox-denied', async () => {
  const denied = VerifiableReward.verifiableVerdictForCode(
    () => 'node --check %CODE_FILE%',
    { sandbox: sandboxOf({ allowed: false, reason: '策略命中', category: 'command' }) },
  );
  const withReason = await denied(codeOf('d1', 'const a = 1;\n'));
  assert.equal(withReason.reward, 0);
  assert.equal(withReason.verifiable, false);
  assert.equal(withReason.reason, 'unverifiable:sandbox-denied:策略命中');

  const bare = VerifiableReward.verifiableVerdictForCode(
    () => 'node --check %CODE_FILE%',
    { sandbox: sandboxOf({ allowed: false, category: 'command' } as never) },
  );
  const withoutReason = await bare(codeOf('d2', 'const a = 1;\n'));
  assert.equal(withoutReason.reason, 'unverifiable:sandbox-denied:sandbox denied');
});

test('verifiableVerdictForCode：默认 PolicySandbox 拒绝危险命令', async () => {
  const verdictFor = VerifiableReward.verifiableVerdictForCode(() => 'rm -rf /');
  const verdict = await verdictFor(codeOf('danger', 'x'));
  assert.equal(verdict.reward, 0);
  assert.equal(verdict.verifiable, false);
  assert.match(verdict.reason, /^unverifiable:sandbox-denied:/u);
});

test('verifiableVerdictForCode：spawn 同步抛错 ⇒ spawn-error', async () => {
  // 空命令：通过策略地板（无危险词），但 `spawn('')` 同步抛 ERR_INVALID_ARG_VALUE，
  // 让 AsyncChildProcess 的 Promise 直接拒绝 ⇒ 命中 spawn-error 分支。
  const verdictFor = VerifiableReward.verifiableVerdictForCode(() => '');
  const verdict = await verdictFor(codeOf('spawn', 'x'));
  assert.equal(verdict.reward, 0);
  assert.equal(verdict.verifiable, false);
  assert.match(verdict.reason, /^unverifiable:spawn-error:/u);
});

test('verifiableRewardForCode：由明细版收口为裸数值', async () => {
  const reward = VerifiableReward.verifiableRewardForCode(() => 'node --check %CODE_FILE%', {
    codeFileExtension: '.js',
  });
  assert.equal(await reward(codeOf('ok', 'const a = 1;\n')), 1);
  assert.equal(await reward(codeOf('bad', 'const = ;\n')), 0);
});

test('Bootstrap.mulberry32：同种子同序列、不同种子不同、值域 [0,1)', () => {
  const first = Bootstrap.mulberry32(DEFAULT_BOOTSTRAP_SEED);
  const second = Bootstrap.mulberry32(DEFAULT_BOOTSTRAP_SEED);
  const other = Bootstrap.mulberry32(1);
  const a = Array.from({ length: 16 }, () => first());
  const b = Array.from({ length: 16 }, () => second());
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, Array.from({ length: 16 }, () => other()));
  for (const value of a) {
    assert.ok(value >= 0 && value < 1);
  }
});

test('Bootstrap.percentile：空数组、比例夹取与最近秩', () => {
  assert.equal(Bootstrap.percentile([], 0.5), 0);
  assert.equal(Bootstrap.percentile([1, 2, 3, 4], -1), 1, 'p<0 夹到 0');
  assert.equal(Bootstrap.percentile([1, 2, 3, 4], 2), 4, 'p>1 夹到 1');
  assert.equal(Bootstrap.percentile([5], 0.5), 5);
  assert.equal(Bootstrap.percentile([10, 20, 30, 40], 0.5), 30);
});

test('Bootstrap.bootstrapInterval：空样本、rounds 下限、种子可复现与自定义 alpha', () => {
  assert.deepEqual(Bootstrap.bootstrapInterval<number>([], () => 1), {
    mean: 0,
    lo: 0,
    hi: 0,
    rounds: 2000,
  });

  const items = [1, 2, 3, 4, 5];
  const mean = (resample: readonly number[]): number =>
    resample.reduce((sum, value) => sum + value, 0) / resample.length;

  const zeroRounds = Bootstrap.bootstrapInterval(items, mean, { rounds: 0 });
  assert.equal(zeroRounds.rounds, 1, 'rounds 下限为 1');

  const once = Bootstrap.bootstrapInterval(items, mean, { rounds: 64, seed: 123, alpha: 0.2 });
  const twice = Bootstrap.bootstrapInterval(items, mean, { rounds: 64, seed: 123, alpha: 0.2 });
  assert.deepEqual(once, twice, '同种子恒同区间');
  assert.equal(once.rounds, 64);
  assert.ok(once.lo <= once.mean && once.mean <= once.hi);

  const defaultSeed = Bootstrap.bootstrapInterval(items, mean, { rounds: 32 });
  assert.equal(defaultSeed.rounds, 32);
});

test('候选代码被沙箱拒绝或裁决抛错时仍清理已写入的文件', async () => {
  for (const reject of [false, true]) {
    let path = '';
    const verdict = VerifiableReward.verifiableVerdictForCode(() => '%CODE_FILE%', {
      sandbox: {
        name: 'inspect-file',
        check: async (action) => {
          path = String(action.target).slice(1, -1);
          assert.equal(existsSync(path), true);
          if (reject) throw new Error('sandbox failed');
          return { allowed: false, category: 'command', reason: 'denied' };
        },
      },
    });
    const run = verdict(codeOf('cleanup', 'test'));
    if (reject) await assert.rejects(run, /sandbox failed/u);
    else assert.equal((await run).reason, 'unverifiable:sandbox-denied:denied');
    assert.notEqual(path, '');
    assert.equal(existsSync(path), false);
  }
});
