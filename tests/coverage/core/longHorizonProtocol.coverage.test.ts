/**
 * 覆盖率补测（域 D / context）：`LongHorizonProtocol` + `LongHorizonStateStore`。
 *
 * 覆盖目标：
 *  - 静态派生（slug/title/seed/oneLine）的边界与截断；
 *  - ensure 的创建/幂等/损坏备份重建/非法 slug/写盘失败五条路径；
 *  - read 的标题与 verifyCommand 回落、renderPrimer 的四种文案分支；
 *  - markFeature 命中/未知 id/未初始化；
 *  - appendProgress 的字符串与结构化两种形态、裁剪触发；
 *  - verify 的未配置/沙箱拒绝/无执行器/成功/失败/超时/截断/异常/取消；
 *  - StateStore 的形状校验、损坏读取、UTF-8 安全尾部裁剪与备份上限。
 */
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { SandboxPort } from '../../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { TestCommandRunner } from '../../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../src/contracts/ports/runtime/testRunOutcome.ts';
import { LongHorizonProtocol } from '../../../src/kernel/autonomy/longHorizonProtocol.ts';
import { LongHorizonStateStore } from '../../../src/kernel/autonomy/longHorizonStateStore.ts';

/** 拒绝一切动作的沙箱。 */
class DenyingSandbox implements SandboxPort {
  public readonly name = 'deny';
  public async check(): Promise<{ allowed: false; reason: string; category: 'os' }> {
    return { allowed: false, reason: 'denied by test', category: 'os' };
  }
}

/** 固定 outcome 的验证执行器。 */
class ScriptedRunner implements TestCommandRunner {
  public outcome: TestRunOutcome = { exitCode: 0, output: 'ok', timedOut: false };
  public error: unknown;
  public calls = 0;
  public lastArgs: readonly unknown[] = [];

  public async run(...args: readonly unknown[]): Promise<TestRunOutcome> {
    this.calls += 1;
    this.lastArgs = args;
    if (this.error !== undefined) throw this.error;
    return this.outcome;
  }
}

/** 每个用例一个临时工作区，用完清理。 */
const withRoot = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** 任务目录里某文件的绝对路径。 */
const taskFile = (root: string, slug: string, name: string): string =>
  join(root, '.attestkern', 'tasks', slug, name);

test('静态派生：slug 校验/派生、标题、种子功能与单行化', () => {
  assert.equal(LongHorizonProtocol.isValidSlug('sess-abc-1'), true);
  assert.equal(LongHorizonProtocol.isValidSlug('ABC'), false);
  assert.equal(LongHorizonProtocol.isValidSlug('-abc'), false);
  assert.equal(LongHorizonProtocol.isValidSlug('a'.repeat(65)), false);
  assert.equal(LongHorizonProtocol.isValidSlug('a..b'), false);

  assert.equal(LongHorizonProtocol.slugFor('Sess_ABC!!'), 'sess-sess-abc');
  assert.equal(LongHorizonProtocol.slugFor('---'), 'sess-task');
  assert.equal(LongHorizonProtocol.slugFor('x'.repeat(80)).length, 'sess-'.length + 48);

  assert.equal(LongHorizonProtocol.titleOfPrompt('\n# 标题\n正文'), '标题');
  assert.equal(LongHorizonProtocol.titleOfPrompt('> 引用标题'), '引用标题');
  assert.equal(LongHorizonProtocol.titleOfPrompt('* 列表标题'), '列表标题');
  assert.equal(LongHorizonProtocol.titleOfPrompt('x'.repeat(100)).length, 81);
  assert.equal(LongHorizonProtocol.titleOfPrompt(' \n \n'), '未命名任务');

  const seeds = LongHorizonProtocol.seedFeaturesFromPrompt(
    ['- 一', '- 一', '* 二', '1. 三', '2) 四', '普通行'].join('\n'),
  );
  assert.deepEqual(seeds, ['一', '二', '三', '四']);
  const capped = LongHorizonProtocol.seedFeaturesFromPrompt(
    Array.from({ length: 12 }, (_, index) => `- f${String(index)}`).join('\n'),
  );
  assert.equal(capped.length, 8);
  const longSeed = LongHorizonProtocol.seedFeaturesFromPrompt(`- ${'长'.repeat(130)}`);
  assert.equal(longSeed[0]?.length, 121);
  assert.deepEqual(LongHorizonProtocol.seedFeaturesFromPrompt('没有列表项'), ['没有列表项']);

  assert.equal(LongHorizonProtocol.oneLine('  a\n\n b  ', 10), 'a b');
  assert.equal(LongHorizonProtocol.oneLine('abcdef', 3), 'abc…');
});

test('ensure：首次创建三件套，二次幂等不再新建', async () => {
  await withRoot(async (root) => {
    const protocol = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-ensure',
      title: '标题',
      verifyCommand: ' npm test ',
      seedFeatures: ['F-a', 'F-b'],
      now: () => Date.parse('2026-12-06T00:00:00.000Z'),
    });
    const first = protocol.ensure();
    assert.equal(first.ok, true);
    assert.equal(first.created, true);
    assert.equal(first.repaired, false);
    assert.equal(first.state.features.length, 2);
    assert.equal(first.state.title, '标题');
    assert.equal(first.state.verifyCommand, 'npm test');
    assert.equal(first.state.initialized, true);
    assert.equal(first.state.corrupt, false);
    assert.ok(existsSync(taskFile(root, 'sess-ensure', 'progress.md')));
    assert.ok(existsSync(taskFile(root, 'sess-ensure', 'init.sh')));
    assert.ok(existsSync(taskFile(root, 'sess-ensure', 'init.cmd')));
    const script = readFileSync(taskFile(root, 'sess-ensure', 'init.sh'), 'utf8');
    assert.ok(script.includes('npm test'));

    const second = protocol.ensure();
    assert.equal(second.created, false);
    assert.equal(second.repaired, false);
    assert.equal(second.state.features.length, 2);

    // 默认种子（未提供 seedFeatures）与未配置 verifyCommand 的脚本文案。
    const plain = new LongHorizonProtocol({ workspaceRoot: root, slug: 'sess-plain' });
    assert.equal(plain.ensure().state.features[0]?.description, '完成用户请求');
    const plainScript = readFileSync(taskFile(root, 'sess-plain', 'init.sh'), 'utf8');
    assert.ok(plainScript.includes('未配置 verifyCommand'));
    const plainCmd = readFileSync(taskFile(root, 'sess-plain', 'init.cmd'), 'utf8');
    assert.ok(plainCmd.includes('未配置 verifyCommand'));
  });
});

test('ensure：损坏的 features.json 备份后重建（坏 JSON / 形状不符 / 空种子）', async () => {
  await withRoot(async (root) => {
    const protocol = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-corrupt',
      seedFeatures: [],
      now: () => Date.parse('2026-12-06T00:00:00.000Z'),
    });
    const dir = join(root, '.attestkern', 'tasks', 'sess-corrupt');
    mkdirSync(dir, { recursive: true });
    writeFileSync(taskFile(root, 'sess-corrupt', 'features.json'), '{not json', 'utf8');
    const repaired = protocol.ensure();
    assert.equal(repaired.repaired, true);
    assert.equal(repaired.created, false);
    assert.equal(repaired.state.corrupt, false);
    assert.equal(repaired.state.features[0]?.description, '完成用户请求');
    const backups = readdirSync(dir).filter((name) => name.startsWith('features.json.corrupt-'));
    assert.equal(backups.length, 1);

    // 形状不符（features 不是数组）也算损坏。
    writeFileSync(taskFile(root, 'sess-corrupt', 'features.json'), '{"features": {}}', 'utf8');
    assert.equal(protocol.read().corrupt, true);
    assert.equal(protocol.ensure().repaired, true);
  });
});

test('非法 slug 与写盘失败：ensure/appendProgress/markFeature 全部 fail-closed', async () => {
  await withRoot(async (root) => {
    const invalid = new LongHorizonProtocol({ workspaceRoot: root, slug: 'Bad Slug', verifyCommand: 'x' });
    assert.equal(invalid.available, false);
    assert.equal(invalid.taskDir, '');
    const ensured = invalid.ensure();
    assert.equal(ensured.ok, false);
    assert.match(ensured.reason ?? '', /非法任务 slug/u);
    assert.equal(ensured.state.initialized, false);
    assert.equal(invalid.appendProgress('note'), false);
    const marked = invalid.markFeature('F1', true);
    assert.equal(marked.ok, false);
    assert.match(marked.reason ?? '', /缺失或损坏/u);
    assert.equal(invalid.renderPrimer(), '');
  });

  await withRoot(async (root) => {
    // 把「工作区根」换成一个普通文件：mkdirSync/写入必然失败 ⇒ 返回 ok:false，不抛。
    const fileAsRoot = join(root, 'not-a-dir');
    writeFileSync(fileAsRoot, 'x', 'utf8');
    const broken = new LongHorizonProtocol({ workspaceRoot: fileAsRoot, slug: 'sess-broken' });
    const ensured = broken.ensure();
    assert.equal(ensured.ok, false);
    assert.ok((ensured.reason ?? '').length > 0);
    assert.equal(broken.appendProgress('note'), false);
  });
});

test('read / renderPrimer：标题后缀、下一步、全部完成与未配置验证命令', async () => {
  await withRoot(async (root) => {
    const titled = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-primer',
      title: '总目标',
      seedFeatures: ['第一项', '第二项'],
    });
    titled.ensure();
    const primer = titled.renderPrimer();
    assert.ok(primer.includes('sess-primer'));
    assert.ok(primer.includes('总目标'));
    assert.ok(primer.includes('F1 · 第一项'));
    assert.ok(primer.includes('0/2') || primer.includes('0 / 2'));
    assert.ok(primer.includes('未配置'));

    assert.equal(titled.markFeature('F1', true).ok, true);
    assert.equal(titled.markFeature('F2', true).ok, true);
    const allDone = titled.renderPrimer();
    assert.ok(allDone.includes('全部功能已勾选'));
    assert.ok(allDone.includes('2/2'));

    // 未初始化（无 features.json）⇒ 空 primer。
    const uninitialized = new LongHorizonProtocol({ workspaceRoot: root, slug: 'sess-empty' });
    assert.equal(uninitialized.renderPrimer(), '');

    // 标题为空 ⇒ 无 titleSuffix（标题占位不出现）。
    const untitled = new LongHorizonProtocol({ workspaceRoot: root, slug: 'sess-untitled' });
    untitled.ensure();
    assert.match(untitled.renderPrimer(), /^【长时程任务】sess-untitled\n/u);
  });
});

test('markFeature：未知 id 拒绝；已知 id 原子写回', async () => {
  await withRoot(async (root) => {
    const protocol = new LongHorizonProtocol({ workspaceRoot: root, slug: 'sess-mark' });
    protocol.ensure();
    const unknown = protocol.markFeature('F9', true);
    assert.equal(unknown.ok, false);
    assert.match(unknown.reason ?? '', /未知功能 id/u);
    const ok = protocol.markFeature('F1', true);
    assert.equal(ok.ok, true);
    assert.equal(ok.feature?.id, 'F1');
    assert.equal(ok.feature?.passes, true);
    const cancelled = protocol.markFeature('F1', false);
    assert.equal(cancelled.feature?.passes, false);
  });
});

test.skipIf(process.platform !== 'linux')(
  'markFeature：写盘失败 fail-closed（只读任务目录，返回结构化 reason）',
  async () => {
    await withRoot(async (root) => {
      const protocol = new LongHorizonProtocol({ workspaceRoot: root, slug: 'sess-mark' });
      protocol.ensure();
      // 原子写 = 写临时文件 + rename 到目标。POSIX 的 rename 只查**父目录**写权限，
      // 目标文件自身的只读位拦不住替换（0o444 文件在 CI 上 rename 照样成功 ⇒ 假绿）。
      // 故把任务目录置 0o555：临时文件创建与 rename 都被内核拒绝 ⇒ 结构化 reason（不抛）。
      // 仅 POSIX 可靠：win32 的只读位/ACL 对目录列举不构成同语义阻断，该口径由 POSIX 钉。
      const taskDir = join(root, '.attestkern', 'tasks', 'sess-mark');
      chmodSync(taskDir, 0o555);
      try {
        const failed = protocol.markFeature('F1', true);
        assert.equal(failed.ok, false);
        assert.equal(failed.feature, undefined);
        assert.ok((failed.reason ?? '').length > 0);
      } finally {
        chmodSync(taskDir, 0o755);
      }
    });
  },
);

test('appendProgress：字符串备注与结构化输入（含各可选字段的省略分支）', async () => {
  await withRoot(async (root) => {
    let nowMs = Date.parse('2026-12-06T01:02:03.000Z');
    const protocol = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-progress',
      now: () => nowMs,
    });
    assert.equal(protocol.appendProgress('  第一条\n备注  '), true);
    const afterFirst = protocol.read().progressBytes;
    assert.ok(afterFirst > 0);
    assert.equal(protocol.appendProgress({ note: '没有工具调用或验证' }), true);
    assert.ok(protocol.read().progressBytes > afterFirst);

    nowMs += 1_000;
    assert.equal(
      protocol.appendProgress({
        userPrompt: '  用户提示  ',
        toolFailures: 2,
        failedTools: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
        verify: 'failed',
        verifyDetail: 'exit=1',
        note: '备注',
        at: new Date('2026-12-06T02:00:00.000Z'),
      }),
      true,
    );
    assert.equal(
      protocol.appendProgress({
        userPrompt: '   ',
        toolFailures: 0,
        verify: 'skipped',
        verifyDetail: '',
        note: '',
      }),
      true,
    );
    const text = readFileSync(taskFile(root, 'sess-progress', 'progress.md'), 'utf8');
    assert.ok(text.includes('2026-12-06T02:00:00.000Z'));
    assert.ok(text.includes('用户提示: 用户提示'));
    assert.ok(text.includes('工具失败: 2（a, b, c, d, e, f, g, h）'));
    assert.ok(text.includes('验证: failed（exit=1）'));
    assert.ok(text.includes('验证: skipped'));
    assert.ok(!text.includes('用户提示: \n'));
    assert.ok(text.includes('备注: 第一条 备注'));
  });
});

test('appendProgress：超过 256 KiB 自动按 UTF-8 完整码点裁剪', async () => {
  await withRoot(async (root) => {
    const protocol = new LongHorizonProtocol({ workspaceRoot: root, slug: 'sess-trim' });
    protocol.ensure();
    const note = '汉'.repeat(400);
    for (let index = 0; index < 250; index += 1) {
      assert.equal(protocol.appendProgress(note), true);
    }
    const file = taskFile(root, 'sess-trim', 'progress.md');
    const bytes = readFileSync(file);
    assert.ok(bytes.length <= 256 * 1024);
    const text = bytes.toString('utf8');
    assert.ok(text.includes('较早记录已裁剪'));
    assert.ok(!text.includes('\uFFFD'));
  });
});

test('verify：未配置/沙箱拒绝/无执行器/成功/失败/超时/截断/异常/取消', async () => {
  await withRoot(async (root) => {
    const unset = new LongHorizonProtocol({ workspaceRoot: root, slug: 'sess-v' });
    const notConfigured = await unset.verify();
    assert.equal(notConfigured.ran, false);
    assert.match(notConfigured.error ?? '', /未配置 verifyCommand/u);

    const denied = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-v',
      verifyCommand: 'npm test',
      sandbox: new DenyingSandbox(),
      verificationRunner: new ScriptedRunner(),
    });
    assert.match((await denied.verify()).error ?? '', /验证命令被沙箱拒绝/u);

    const noRunner = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-v',
      verifyCommand: 'npm test',
    });
    assert.match((await noRunner.verify()).error ?? '', /未配置受控验证执行器/u);

    const runner = new ScriptedRunner();
    runner.outcome = { exitCode: 0, output: 'ok', timedOut: false };
    const success = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-v',
      verifyCommand: 'npm test',
      verificationRunner: runner,
    });
    const ok = await success.verify({ signal: new AbortController().signal });
    assert.equal(ok.ran, true);
    assert.equal(ok.ok, true);
    assert.equal(ok.truncated, false);
    assert.equal(runner.lastArgs.length, 6);

    runner.outcome = { exitCode: 3, output: 'fail', timedOut: false };
    assert.equal((await success.verify()).ok, false);
    runner.outcome = { exitCode: 0, output: 'big', timedOut: false, truncated: true };
    assert.equal((await success.verify()).ok, false);
    runner.outcome = { exitCode: 0, output: 'slow', timedOut: true };
    assert.equal((await success.verify()).ok, false);

    runner.error = new Error('spawn failed');
    const failed = await success.verify();
    assert.equal(failed.ran, false);
    assert.match(failed.error ?? '', /spawn failed/u);
    runner.error = 'runner disconnected';
    assert.equal((await success.verify()).error, 'runner disconnected');

    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await success.verify({ signal: aborted.signal, force: true });
    assert.equal(cancelled.ran, false);
  });
});

test('StateStore：路径越界/形状校验/损坏读取/UTF-8 尾部切片/损坏备份只留 5 份', async () => {
  await withRoot(async (root) => {
    const directory = join(root, '.attestkern', 'tasks', 'sess-store');
    mkdirSync(directory, { recursive: true });
    const store = new LongHorizonStateStore({
      directory,
      valid: true,
      slug: 'sess-store',
      options: { workspaceRoot: root, slug: 'sess-store', now: () => Date.parse('2026-12-06T00:00:00.000Z') },
    });
    const invalidStore = new LongHorizonStateStore({
      directory: '',
      valid: false,
      slug: 'bad',
      options: { workspaceRoot: root, slug: 'bad' },
    });

    // 路径越界 fail-closed。
    assert.equal(LongHorizonStateStore.taskPath(directory, false, 'x'), undefined);
    assert.equal(LongHorizonStateStore.taskPath(directory, true, '..'), undefined);
    assert.equal(invalidStore.progressBytes(), 0);
    assert.deepEqual(invalidStore.readFeaturesFile(), { exists: false, corrupt: false, data: undefined });

    // 缺失文件。
    assert.deepEqual(store.readFeaturesFile(), { exists: false, corrupt: false, data: undefined });
    assert.equal(store.progressBytes(), 0);

    // 坏 JSON / 形状不符都收敛为 corrupt。
    writeFileSync(join(directory, 'features.json'), '\uFEFF{bad', 'utf8');
    assert.equal(store.readFeaturesFile().corrupt, true);
    writeFileSync(join(directory, 'features.json'), '[]', 'utf8');
    assert.equal(store.readFeaturesFile().corrupt, true);
    writeFileSync(join(directory, 'features.json'), '{"features": [{"id": ""}]}', 'utf8');
    assert.equal(store.readFeaturesFile().corrupt, true);
    writeFileSync(join(directory, 'features.json'), '{"features": [{"id": "F1", "description": "d"}]}', 'utf8');
    const parsed = store.readFeaturesFile();
    assert.equal(parsed.corrupt, false);
    assert.equal(parsed.data?.schemaVersion, 1);
    assert.equal(parsed.data?.title, '');
    assert.equal(parsed.data?.verifyCommand, undefined);
    assert.equal(typeof parsed.data?.createdAt, 'string');

    // 损坏备份只保留最近 5 份。
    for (let index = 0; index < 8; index += 1) store.backupCorrupt();
    const backups = readdirSync(directory).filter((name) => name.startsWith('features.json.corrupt-'));
    assert.ok(backups.length <= 5);

    // UTF-8 尾部切片：不切断码点、超预算才切。
    assert.equal(LongHorizonStateStore.utf8TailWithinBytes('abc', 10), 'abc');
    assert.equal(LongHorizonStateStore.utf8TailWithinBytes('汉汉', 6), '汉汉');
    assert.equal(LongHorizonStateStore.utf8TailWithinBytes('汉汉', 4), '汉');
    assert.equal(LongHorizonStateStore.utf8TailWithinBytes('汉汉', 0), '');

    // progress.doc 超限裁剪：无「## 」段落头时走字符对半切分支。
    const progressPath = join(directory, 'progress.md');
    writeFileSync(progressPath, 'a'.repeat(300 * 1024), 'utf8');
    store.trimProgressIfNeeded(progressPath);
    assert.ok(statSync(progressPath).size <= 256 * 1024);
    assert.ok(readFileSync(progressPath, 'utf8').includes('较早记录已裁剪'));

    // 不存在/未超限：no-op。
    store.trimProgressIfNeeded(join(directory, 'missing.md'));
    writeFileSync(progressPath, 'small', 'utf8');
    store.trimProgressIfNeeded(progressPath);
    assert.equal(readFileSync(progressPath, 'utf8'), 'small');

    // defaultFeatures：空种子回落一条，超过 8 条截断。
    assert.equal(invalidStore.defaultFeatures().features.length, 1);
    const many = new LongHorizonStateStore({
      directory,
      valid: true,
      slug: 'sess-store',
      options: {
        workspaceRoot: root,
        slug: 'sess-store',
        seedFeatures: Array.from({ length: 12 }, (_, index) => `f${String(index)}`),
        verifyCommand: 'npm test',
      },
    });
    const defaults = many.defaultFeatures();
    assert.equal(defaults.features.length, 8);
    assert.equal(defaults.verifyCommand, 'npm test');
    assert.equal(defaults.title, '');

    // ensureFile：已存在不覆盖。
    store.ensureFile('progress.md', 'replacement');
    assert.equal(readFileSync(progressPath, 'utf8'), 'small');
  });
});
