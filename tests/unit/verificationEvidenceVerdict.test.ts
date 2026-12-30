/**
 * 验证证据判据（2026-12-12 CR R4/p19-3 + R4/p19-2）：
 *  - `exit 0 + # tests 0` 在**回合末闸门**上同样不得判通过；
 *  - 写后诊断按调用期 ctx 根解析目标（子代理隔离树）。
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'vitest';

import { TurnEndCompletionGate } from '../../src/kernel/adapters/tool/verify/turnEndCompletionGate.ts';
import { TestEvidenceVerdict } from '../../src/kernel/adapters/tool/verify/testEvidenceVerdict.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { PostWriteDiagnosticsPort } from '../../src/kernel/adapters/tool/verify/postWriteDiagnosticsPort.ts';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';

const ROOT = '/ws/parent';
const CHILD = '/ws/parent/.attestkern-worktrees/wt-1';

/** 固定输出的测试执行器。 */
const runnerOf = (output: string): TestCommandRunner => ({
  run: async (...args) => ({ exitCode: 0, output, timedOut: false, attemptId: args[6]! }),
});

const gateOf = (output: string): TurnEndCompletionGate =>
  new TurnEndCompletionGate({
    policy: SelfVerifyPolicy.from({
      command: 'npm test',
      timeoutMs: 5_000,
      maxOutputBytes: 4_096,
      maxDigestLines: 5,
    }),
    workspaceRoot: ROOT,
    runner: runnerOf(output),
  });

test('回合末闸门：exit 0 + # tests 0 ⇒ 未通过（零测试 ≠ 通过）', async () => {
  const verdict = await gateOf('# tests 0\n# pass 0\n').verify('s1');
  assert.match(String(verdict), /零测试/u);
});

test('回合末闸门：exit 0 + 汇总行含 failed ⇒ 未通过（以计数为准）', async () => {
  const verdict = await gateOf('# tests 3\n# pass 2\n# fail 1\n').verify('s1');
  assert.match(String(verdict), /失败用例/u);
});

test('回合末闸门：exit 0 + 拿不到汇总行 ⇒ 不拦（无证据不做环境检测器）', async () => {
  assert.equal(await gateOf('build ok\n').verify('s1'), undefined);
});

test('TestEvidenceVerdict：零测试优先于计数判据，且计数随报告透出', () => {
  const verdict = TestEvidenceVerdict.of('npm test', '# tests 0\n');
  assert.equal(verdict.counts.zeroEvidence, true);
  assert.match(String(verdict.blocker()), /一条测试都没跑/u);
  assert.equal(TestEvidenceVerdict.of('npm test', '# tests 2\n# pass 2\n').blocker(), undefined);
});

test('写后诊断：目标按 ctx 根解析（子代理隔离树），而不是装配期根', async () => {
  const seen: string[] = [];
  const inner = {
    name: 'inner',
    list: () => [],
    execute: async () => ({ callId: 'c1', ok: true, output: 'written' }),
  } as ToolPort;
  const port = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: ROOT,
    diagnostics: (file) => {
      seen.push(file);
      return Promise.resolve({ file, diagnostics: [], status: 'fresh' });
    },
    shouldCheck: () => true,
  });
  await port.execute(
    {
      id: 'c1',
      name: TOOL_NAMES.writeFile,
      arguments: { path: 'src/a.ts', content: 'export const a = 1;\n' },
    },
    { sessionId: 's-child', workspaceRoot: CHILD },
  );
  assert.deepEqual(seen, [resolve(CHILD, 'src/a.ts')]);
});
