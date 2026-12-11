/**
 * wave6 清扫 · 文件工具残余（账本 / 基线存储 / 字符串替换 / edit / apply_patch / review_diff）。
 *
 * 覆盖既有判据未走到的出口：
 *  - `FileContentLedger`：字节数/条目数诊断、越界路径的失效扫描、8192 路径淘汰、
 *    单路径 128 会话淘汰；
 *  - `SessionBaselineStore`：诊断计数与 LRU 淘汰；
 *  - `StringReplaceEditor`：模糊路径的多命中歧义、空白 old_string 的空 needle；
 *  - `EditFileTool`：三方合并超限（too-large）路径；
 *  - `ApplyPatchTool`：有基线时「补丁不改变内容」的短路；
 *  - `ReviewDiffTool`：不可解析报告、对象包裹 findings、建议/行号/未知严重度归一。
 *
 * 全部在 `attestkern-cov-w-` 独立目录内，不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, test } from 'vitest';

import { FileContentLedger } from '../../../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import { SessionBaselineStore } from '../../../../src/kernel/adapters/tool/fs/sessionBaselineStore.ts';
import { StringReplaceEditor } from '../../../../src/kernel/adapters/tool/fs/stringReplaceEditor.ts';
import { EditFileTool } from '../../../../src/kernel/adapters/tool/fs/editFileTool.ts';
import { ApplyPatchTool } from '../../../../src/kernel/adapters/tool/fs/applyPatchTool.ts';
import { ReviewDiffTool } from '../../../../src/kernel/adapters/tool/verify/reviewDiffTool.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 最小工具调用。 */
const callOf = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: 'call-1',
  name,
  arguments: args,
});

/** 最小工具上下文。 */
const contextOf = (workspaceRoot: string, sessionId = 'sess-1'): ToolContext => ({
  sessionId,
  workspaceRoot,
});

test('FileContentLedger：诊断计数与越界路径的失效扫描（relative 缺失分支）', () => {
  const ledger = new FileContentLedger();
  const inRoot = join(process.cwd(), 'src', 'index.ts');
  const outRoot = resolve(process.cwd(), '..', 'outside.ts');
  ledger.remember(inRoot, 'A');
  ledger.remember(outRoot, 'B');
  assert.equal(ledger.size(), 2);
  assert.equal(ledger.baselineBytes(), 0, '无 owner 的 remember 不保存全文基线');
  ledger.observe(inRoot, 'A', 'owner-1');
  assert.equal(ledger.baselineBytes(), 1);
  assert.equal(ledger.ownerCountOf(inRoot), 1);
  assert.equal(ledger.forgetMentionedIn('nothing here', process.cwd()), 0, '越界路径不参与前缀失效');
  assert.equal(ledger.size(), 2);
  assert.equal(FileContentLedger.shortHash(undefined), '(none)');
  assert.equal(FileContentLedger.shortHash(''), '(none)');
  assert.equal(FileContentLedger.shortHash('abcdef1234567890'), 'abcdef123456');
  assert.match(FileContentLedger.conflictMessage('a.ts'), /a\.ts 自上次读取后/u);
  assert.match(FileContentLedger.conflictMessage('a.ts', 'v1→v2'), /（v1→v2）/u);
});

test('FileContentLedger：入口经 Shell 命中相对路径与正斜杠形式都失效', () => {
  const root = rootOf();
  const absolute = join(root, 'src', 'a.ts');
  const ledger = new FileContentLedger();
  ledger.remember(absolute, 'A');
  // 反斜杠形式只在 win32 语义下与记账键同构（POSIX 上 `src\a.ts` 是一个合法的不同文件名，
  // 记账键也是正斜杠形态，天然不命中——这是平台正确行为而非缺陷）。
  if (process.platform === 'win32') {
    assert.equal(ledger.forgetMentionedIn('echo x > src\\a.ts', root), 1);
  } else {
    assert.equal(ledger.forgetMentionedIn('echo x > src\\a.ts', root), 0, 'POSIX 反斜杠是不同文件名，不得误失效');
  }

  ledger.remember(absolute, 'A');
  assert.equal(ledger.forgetMentionedIn('cat src/a.ts', root), 1);

  ledger.remember(absolute, 'A');
  assert.equal(ledger.forgetMentionedIn(`cat ${absolute}`, root), 1);

  assert.equal(ledger.forgetMentionedIn('', root), 0);
});

test('FileContentLedger：8192 路径上限按插入序淘汰最旧；128 会话上限淘汰最旧会话', () => {
  const ledger = new FileContentLedger();
  for (let index = 0; index < 8_193; index += 1) {
    ledger.remember(join(process.cwd(), 'src', `f${String(index)}.ts`), 'x');
  }
  assert.equal(ledger.size(), 8_192);
  assert.equal(ledger.baselineOf(join(process.cwd(), 'src', 'f0.ts')), undefined, '最旧路径被淘汰');
  assert.notEqual(ledger.baselineOf(join(process.cwd(), 'src', 'f8192.ts')), undefined);

  const target = join(process.cwd(), 'src', 'owners.ts');
  for (let index = 0; index < 129; index += 1) {
    ledger.remember(target, `v${String(index)}`, `owner-${String(index)}`);
  }
  assert.equal(ledger.ownerCountOf(target), 128);
});

test('SessionBaselineStore：诊断计数、单条超限丢弃与 LRU 淘汰', () => {
  const store = new SessionBaselineStore({ maxEntries: 2, maxBytes: 10, maxEntryBytes: 4 });
  store.set('/a', 'o', 'x'.repeat(5));
  assert.equal(store.size(), 0, '超过单条上限直接丢弃（连旧基线也不留）');
  store.set('/a', 'o', '1234');
  store.set('/b', 'o', '1234');
  assert.equal(store.sizeBytes(), 8);
  store.set('/c', 'o', '1234');
  assert.equal(store.size(), 2, '条目数上限触发淘汰');
  assert.equal(store.get('/a', 'o'), undefined);

  const byBytes = new SessionBaselineStore({ maxEntries: 10, maxBytes: 6, maxEntryBytes: 100 });
  byBytes.set('/x', 'o', '1234');
  byBytes.set('/y', 'o', '1234');
  assert.equal(byBytes.size(), 1, '字节上限触发淘汰');
  assert.equal(byBytes.get('/x', 'o'), undefined);

  const lru = new SessionBaselineStore({ maxEntries: 2, maxBytes: 100, maxEntryBytes: 100 });
  lru.set('/1', 'o', 'a');
  lru.set('/2', 'o', 'b');
  assert.equal(lru.get('/1', 'o'), 'a', '命中提升为最近使用');
  lru.set('/3', 'o', 'c');
  assert.equal(lru.get('/2', 'o'), undefined, '最久未使用被淘汰');

  lru.set('/4', 'o', 'd');
  lru.deletePath('/1');
  assert.equal(lru.get('/1', 'o'), undefined);
  assert.equal(lru.sizeBytes(), 2);
});

test('StringReplaceEditor：模糊路径多命中歧义；纯空白 old_string 走空 needle', () => {
  const editor = new StringReplaceEditor();
  const ambiguous = editor.replace('a  b\na  b\n', {
    oldText: 'a b',
    newText: 'x',
    fuzzy: true,
  });
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.ok ? '' : (ambiguous.error ?? ''), /多次|唯一|歧义|more than once/u);

  const replaceAll = editor.replace('a  b\na  b\n', {
    oldText: 'a b',
    newText: 'x',
    fuzzy: true,
    replaceAll: true,
  });
  assert.equal(replaceAll.ok, true);

  const blank = editor.replace('abc', { oldText: '   ', newText: 'x', fuzzy: true });
  assert.equal(blank.ok, false);
  assert.match(blank.ok ? '' : (blank.error ?? ''), /未找到 old_string/u);
});

test('EditFileTool：三方合并超过 MAX_CELLS ⇒ 拒绝并提示重读（不写盘）', async () => {
  const root = rootOf();
  const target = join(root, 'big.txt');
  const baseLines = Array.from({ length: 1_500 }, (_, index) =>
    index === 750 ? 'TARGET' : `line-${String(index)}`,
  );
  const base = `${baseLines.join('\n')}\n`;
  const current = `${base}EXTRA\n`;
  writeFileSync(target, current, 'utf8');

  const ledger = new FileContentLedger();
  ledger.observe(target, base, 'sess-1');
  const tool = new EditFileTool(root, ledger);
  const result = await tool.handle(
    callOf('edit', { path: 'big.txt', old_string: 'TARGET', new_string: 'CHANGED' }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /过大|重读|改动/u);
  assert.equal(readFileSync(target, 'utf8'), current, '拒绝路径不写盘');
});

test('ApplyPatchTool：有会话基线且补丁不改变内容 ⇒ 短路回报「无变化」', async () => {
  const root = rootOf();
  const target = join(root, 'noop.txt');
  writeFileSync(target, 'a\nb\n', 'utf8');
  const ledger = new FileContentLedger();
  ledger.observe(target, 'a\nb\n', 'sess-1');
  const tool = new ApplyPatchTool(root, ledger);
  const patch = ['--- a/noop.txt', '+++ b/noop.txt', '@@ -1,2 +1,2 @@', ' a', ' b', ''].join('\n');
  const result = await tool.handle(
    callOf('apply_patch', { patch }),
    contextOf(root),
  );
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.match(result.output ?? '', /未改变任何文件/u);
  assert.equal(readFileSync(target, 'utf8'), 'a\nb\n');
});

/** 审查模型桩：固定输出原始文本。 */
class ReviewerModel {
  public readonly prompts: string[] = [];

  public constructor(public readonly raw: string) {}

  public async generate(input: { messages: readonly { role: string; content?: unknown }[] }): Promise<{ text: string }> {
    const user = input.messages.find((message) => message.role === 'user');
    this.prompts.push(typeof user?.content === 'string' ? user.content : '');
    return { text: this.raw };
  }
}

test('ReviewDiffTool：不可解析输出 ⇒ ok:false（unparsable）', async () => {
  const tool = new ReviewDiffTool(new ReviewerModel('not json') as unknown as ModelPort);
  const result = await tool.handle(
    callOf('review_diff', { diff: '+x', goal: 'g' }),
    contextOf(process.cwd()),
  );
  assert.equal(result.ok, false);
  assert.ok((result.error ?? '').length > 0, '不可解析必须给出可读错误');

  const emptyObject = new ReviewDiffTool(new ReviewerModel('{}') as unknown as ModelPort);
  const objectResult = await emptyObject.handle(
    callOf('review_diff', { diff: '+x', goal: 'g' }),
    contextOf(process.cwd()),
  );
  assert.equal(objectResult.ok, false, '对象包裹但无 findings 数组同样不可解析');
});

test('ReviewDiffTool：对象包裹 findings、建议后缀、行号取整与未知严重度回落 major', async () => {
  const raw = JSON.stringify({
    findings: [
      {
        severity: 'weird',
        file: 'a.ts',
        line: 12.9,
        issue: '问题',
        evidence: '证据',
        suggestion: '这样改',
      },
      { severity: 'minor', file: 'b.ts', issue: '', evidence: 'x' },
      'not-an-object',
    ],
  });
  const tool = new ReviewDiffTool(new ReviewerModel(raw) as unknown as ModelPort);
  const result = await tool.handle(
    callOf('review_diff', { diff: '+x', goal: 'g', tests: 'pass' }),
    contextOf(process.cwd()),
  );
  assert.equal(result.ok, true, result.ok ? '' : String(result.error));
  assert.match(result.output ?? '', /a\.ts:12/u);
  assert.match(result.output ?? '', /这样改/u);
  assert.equal((result.output ?? '').includes('b.ts'), false, '空 issue 的项被丢弃');
});

test('ReviewDiffTool.review：显式 invokeModel 优先且无 findings 时报告 ok', async () => {
  const model = new ReviewerModel('[]');
  const tool = new ReviewDiffTool(model as unknown as ModelPort);
  const report = await tool.review({
    diff: '+x',
    goal: 'g',
    invokeModel: (async () => ({ text: '[]' })) as unknown as NonNullable<
      Parameters<ReviewDiffTool['review']>[0]['invokeModel']
    >,
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.findings, []);
  assert.equal(model.prompts.length, 0, '显式 invokeModel 时不再调用注入模型');

  const missing = await tool.review({ diff: '+x', goal: 'g' });
  assert.equal(missing.ok, true);
  assert.equal(model.prompts.length, 1, '缺省走注入模型');
});
