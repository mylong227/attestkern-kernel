/**
 * 结论引用检查（R10/A2）判据。
 *
 * 目标：在**不误伤纯问答**的前提下，让「本回合有**文件写类**工具成功、但收尾文本零引用」的
 * 假完成被判 `unverified`。五类断言：
 *  1. 纯类口径：`write_file` 成功 + `done` ⇒ 判负；`write_file` 成功 + `file:line` ⇒ 放行；
 *  2. 不误伤：纯问答 / 只读工具 / `shell`·`remember` 这类「成功但未必产出文件」的
 *     安全写类工具 / 空文本 / 写类失败 都不判负（触发面只认 `FILE_WRITE_TOOL_NAMES`）；
 *  3. 引用形态：URL、裸文件名、**真实出现过的**结果 id 算引用，编造的 id 不算；
 *  4. 证据账本投影：本回合事件切片 → 成功证据（`write_file` 触发，`shell` 不触发）；
 *  5. 接线路：`TurnRunner` 收尾时把判定落到 `verificationState`（不改收尾流程）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CitationChecker } from '../../src/kernel/core/citationChecker.ts';
import { EvidenceLedger } from '../../src/kernel/core/evidenceLedger.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../src/kernel/core/turn/turnPolicy.ts';
import type { TurnOutcome } from '../../src/kernel/core/turnRunner.ts';
import type { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import type { StepOutcome } from '../../src/kernel/core/stepTypes/stepOutcome.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { TOOL_NAMES, FILE_WRITE_TOOL_NAMES, MUTATING_TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';

/** 接线路用例共用的会话 id（事件切片与变更追踪都按会话分区）。 */
const SESSION = 'sess-citation-check';

/** 一条「写类工具成功」的证据视图（`write_file` 写了 `src/a.ts`）。 */
const WRITE_SUCCESS = {
  toolName: TOOL_NAMES.writeFile,
  output: 'Wrote src/a.ts (12 lines)',
} as const;

/** 造一个只落事件、不外发广播的记录器（判据不关心 UI 侧）。 */
const recorderOf = (): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);

/** 脚本化单步执行器的装配项（避免布尔旗标参数）。 */
interface ScriptedStepArgs {
  /** 事件出口。 */
  readonly recorder: SessionRecorder;
  /** 第 2 步（结论文本步）产出的收尾文本。 */
  readonly answer: string;
  /** 第 1 步的工具结果：写成功 / 写失败 / 不调工具（纯问答）。 */
  readonly step1: 'write-ok' | 'write-fail' | 'no-tool';
}

/**
 * 脚本化单步执行器：第 1 步落一次 `write_file` 调用与结果，第 2 步只产出结论文本。
 *
 * 只实现 `TurnRunner` 实际消费的成员（本用例不注入 loopGuard / 预算）。
 */
class ScriptedStepRunner {
  public readonly toolCallsOfLastStep: readonly never[] = [];
  public readonly toolResultsOfLastStep: readonly never[] = [];
  public readonly usageOfLastStep: undefined = undefined;
  private steps = 0;

  /**
   * @param args 事件出口、收尾文本与第 1 步的工具结果形态。
   */
  public constructor(private readonly args: ScriptedStepArgs) {}

  /**
   * @returns 第 1 步 `tool`（或直接 `text`），第 2 步 `text`。
   */
  public async run(): Promise<StepOutcome> {
    this.steps += 1;
    if (this.steps === 2) {
      this.args.recorder.assistant(this.args.answer);
      return 'text';
    }
    if (this.args.step1 === 'no-tool') {
      this.args.recorder.assistant(this.args.answer);
      return 'text';
    }
    this.args.recorder.toolCall('call-citation-1', TOOL_NAMES.writeFile, {
      path: 'src/a.ts',
      content: 'export const a = 1;\n',
    });
    if (this.args.step1 === 'write-ok') {
      this.args.recorder.toolResult('call-citation-1', true, 'Wrote src/a.ts (1 lines)');
    } else {
      this.args.recorder.toolResult('call-citation-1', false, undefined, 'EACCES');
    }
    return 'tool';
  }

  /**
   * @returns 兜底总结文本（本用例第 2 步已产文本，不会走到这里）。
   */
  public async finalize(): Promise<string | undefined> {
    return this.args.answer;
  }
}

/** 跑一个完整回合，返回收尾结果（验证状态由完成判定器写入）。 */
const runTurn = async (step1: ScriptedStepArgs['step1'], answer: string): Promise<TurnOutcome> => {
  const recorder = recorderOf();
  const stepRunner = new ScriptedStepRunner({ recorder, answer, step1 }) as unknown as StepRunner;
  const runner = new TurnRunner({ stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 3 }) });
  return await runner.run({ sessionId: SESSION, workspaceRoot: '/ws' });
};

test('写类成功 + 收尾文本零引用 ⇒ 判负（假完成）', () => {
  const verdict = CitationChecker.check({ finalText: 'done', successes: [WRITE_SUCCESS] });
  assert.equal(verdict.ok, false, '写类工具成功却只说 done，必须判负');
  assert.match(
    verdict.reason ?? '',
    new RegExp(TOOL_NAMES.writeFile, 'u'),
    '原因须点名成功的写类工具（便于回灌/排查）',
  );
});

test('写类成功 + file:line 引用 ⇒ 放行', () => {
  assert.deepEqual(
    CitationChecker.check({
      finalText: '已更新 src/a.ts:12，并跑通相关用例。',
      successes: [WRITE_SUCCESS],
    }),
    { ok: true },
  );
});

test('纯问答 / 只读 / 非落盘写类（shell、remember）⇒ 放行，不误伤', () => {
  assert.deepEqual(CitationChecker.check({ finalText: 'done', successes: [] }), { ok: true });
  assert.deepEqual(
    CitationChecker.check({
      finalText: '完成',
      successes: [{ toolName: TOOL_NAMES.readFile, output: 'const a = 1;' }],
    }),
    { ok: true },
    '只读工具成功不触发引用检查',
  );
  assert.deepEqual(
    CitationChecker.check({
      finalText: '全部 12 个用例通过。',
      successes: [{ toolName: TOOL_NAMES.shell, output: 'Tests 12 passed' }],
    }),
    { ok: true },
    'shell 成功但未必产出工作区文件 ⇒ 不触发检查（安全写类口径不作触发面）',
  );
  assert.deepEqual(
    CitationChecker.check({
      finalText: '已记住。',
      successes: [{ toolName: TOOL_NAMES.remember, output: 'remembered' }],
    }),
    { ok: true },
    'remember 属安全写类口径（持久记忆），不属文件写类 ⇒ 不触发检查',
  );
});

test('写类失败 ⇒ 不惩罚（失败结果不是成功证据）', () => {
  const recorder = recorderOf();
  recorder.toolCall('call-failed-1', TOOL_NAMES.writeFile, { path: 'src/a.ts', content: 'x' });
  recorder.toolResult('call-failed-1', false, undefined, 'EACCES');
  assert.deepEqual(
    EvidenceLedger.citationVerdictOf(recorder.allEvents(), 'done'),
    { ok: true },
    '失败的写类调用不得触发引用判负',
  );
});

test('空 / 空白收尾文本 ⇒ 交给既有逻辑，不重复惩罚', () => {
  assert.deepEqual(
    CitationChecker.check({ finalText: undefined, successes: [WRITE_SUCCESS] }),
    { ok: true },
  );
  assert.deepEqual(
    CitationChecker.check({ finalText: '  \n\t ', successes: [WRITE_SUCCESS] }),
    { ok: true },
  );
});

test('引用形态：URL / 根级固定文件 / 真实结果 id 算引用，编造的 id 不算', () => {
  const cited = (finalText: string): boolean =>
    CitationChecker.check({ finalText, successes: [WRITE_SUCCESS] }).ok;
  assert.equal(cited('结果见 https://example.com/report 的结论段。'), true, 'URL 是引用');
  assert.equal(cited('同步更新了 package.json。'), true, '根级固定文件是引用');
  assert.equal(cited('产物已落盘，id=spill_ab12cd34。'), false, '未在工具输出出现过的 id 不算引用');
  assert.equal(cited('用 Node.js 实现。'), false, '库名不是引用（R10 review 负例）');
  assert.equal(cited('example.com 的接口已改。'), false, '域名不是引用');
  assert.equal(cited('R10.A2 已完成。'), false, '版本/里程碑号不是引用');
  assert.equal(
    CitationChecker.check({
      finalText: '产物已落盘，id=spill_ab12cd34。',
      successes: [{ ...WRITE_SUCCESS, output: 'spilled as spill_ab12cd34 (64 KiB)' }],
    }).ok,
    true,
    '成功工具输出里真实出现过的结果 id 算引用',
  );
  assert.equal(cited('已按需求改完。'), false, '纯叙述既无路径也无 id ⇒ 判负');
});

test('证据账本投影：成功 write_file + done ⇒ 判负；只读 / shell 不算触发面', () => {
  const recorder = recorderOf();
  recorder.toolCall('call-ok-1', TOOL_NAMES.writeFile, { path: 'src/a.ts', content: 'x' });
  recorder.toolResult('call-ok-1', true, 'Wrote src/a.ts');
  recorder.toolCall('call-read-1', TOOL_NAMES.readFile, { path: 'src/a.ts' });
  recorder.toolResult('call-read-1', true, 'export const a = 1;');
  recorder.toolCall('call-shell-1', TOOL_NAMES.shell, { command: 'npx vitest run' });
  recorder.toolResult('call-shell-1', true, 'Tests 12 passed');
  const events = recorder.allEvents();

  assert.equal(EvidenceLedger.citationVerdictOf(events, 'done').ok, false);
  assert.equal(EvidenceLedger.citationVerdictOf(events, '已更新 src/a.ts:1').ok, true);
});

test('触发面名单：文件写类 ⊆ 写类安全口径，且只含落盘工具（含多候选补丁）', () => {
  for (const name of FILE_WRITE_TOOL_NAMES) {
    assert.equal(MUTATING_TOOL_NAMES.has(name), true, `${name} 必须在写类安全口径内`);
  }
  assert.deepEqual(
    [...FILE_WRITE_TOOL_NAMES].sort(),
    [TOOL_NAMES.applyPatch, TOOL_NAMES.edit, TOOL_NAMES.writeFile, TOOL_NAMES.patchCandidates].sort(),
    '触发面 = write_file / edit / apply_patch / patch_candidates（shell、run_code、remember 不在内）',
  );
  assert.equal(FILE_WRITE_TOOL_NAMES.has(TOOL_NAMES.shell), false);
});

test('证据账本投影：本回合只有 shell 成功 ⇒ 不触发引用检查', () => {
  const recorder = recorderOf();
  recorder.toolCall('call-shell-only', TOOL_NAMES.shell, { command: 'git status' });
  recorder.toolResult('call-shell-only', true, 'nothing to commit, working tree clean');
  assert.deepEqual(
    EvidenceLedger.citationVerdictOf(recorder.allEvents(), 'done'),
    { ok: true },
    '只有 shell 成功的回合不得被判 unverified',
  );
});

test('shell 落盘（workspaceChanged）⇒ 触发引用检查；无变更时放行', () => {
  const shell = [{ toolName: TOOL_NAMES.shell, output: 'applied patch' }] as const;
  assert.equal(
    CitationChecker.check({ finalText: 'done', successes: shell, workspaceChanged: true }).ok,
    false,
    'turnDiff 证明工作区变了但结论零引用 ⇒ 判负',
  );
  assert.equal(
    CitationChecker.check({ finalText: 'done', successes: shell, workspaceChanged: false }).ok,
    true,
    '工作区无变更（例如只跑 git status）⇒ 不触发',
  );
  assert.equal(
    CitationChecker.check({
      finalText: '已用 sed 更新 src/a.ts:12',
      successes: shell,
      workspaceChanged: true,
    }).ok,
    true,
    '有引用则放行',
  );
});

test('接线路：写类成功 + done ⇒ 收尾状态 unverified（流程仍收尾）', async () => {
  const outcome = await runTurn('write-ok', 'done');
  assert.equal(outcome.finalText, 'done', '判定不得改写收尾文本');
  assert.equal(outcome.steps, 2, '引用判负不阻断收尾（不额外重试）');
  assert.equal(outcome.verificationState, 'unverified');
});

test('接线路：写类成功 + 引用 ⇒ 不误判 unverified', async () => {
  const outcome = await runTurn('write-ok', '已更新 src/a.ts:1，内容见上述 diff。');
  assert.equal(outcome.verificationState, 'not-run');
});

test('接线路：纯问答（零工具）⇒ 不误判 unverified', async () => {
  const outcome = await runTurn('no-tool', 'done');
  assert.equal(outcome.verificationState, 'not-run', '纯问答不得被引用检查误伤');
});

test('接线路：步数耗尽后的兜底文本同样受引用检查', async () => {
  const recorder = recorderOf();
  const stepRunner = new ExhaustedStepRunner(recorder) as unknown as StepRunner;
  const runner = new TurnRunner({ stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 2 }) });
  const outcome = await runner.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  assert.equal(outcome.finalText, 'done', '兜底总结仍然产出文本');
  assert.equal(outcome.truncated, true, '步数耗尽是截断收尾');
  assert.equal(outcome.verificationState, 'unverified', '兜底文本零引用同样判 unverified');
});

/** 步数耗尽的脚本执行器：只写文件、不产文本，最后靠 `finalize()` 兜底。 */
class ExhaustedStepRunner {
  public readonly toolCallsOfLastStep: readonly never[] = [];
  public readonly toolResultsOfLastStep: readonly never[] = [];
  public readonly usageOfLastStep: undefined = undefined;
  private steps = 0;

  /**
   * @param recorder 事件出口。
   */
  public constructor(private readonly recorder: SessionRecorder) {}

  /**
   * @returns 第 1 步写文件，之后一直空响应。
   */
  public async run(): Promise<StepOutcome> {
    this.steps += 1;
    if (this.steps === 1) {
      this.recorder.toolCall('call-exhaust-1', TOOL_NAMES.writeFile, {
        path: 'src/a.ts',
        content: 'export const a = 1;\n',
      });
      this.recorder.toolResult('call-exhaust-1', true, 'Wrote src/a.ts (1 lines)');
      return 'tool';
    }
    return 'empty';
  }

  /**
   * @returns 兜底总结（零引用）。
   */
  public async finalize(): Promise<string | undefined> {
    return 'done';
  }
}
