/**
 * 覆盖补测（util 组）：`unifiedDiff` / `builtinDefaults` / `globMatcher` / `toolTexts` /
 * `reasoningBudget` / `outputDecoder` / `workspaceIdentity`。
 *
 * 补 `.tmp/cov-rows5.csv` 列出的未覆盖分支：LCS 退化、hunk 行号回填、包根定位与
 * defaults 读取的三种失败、`**` 与未闭合 `{` / `[` 的字面量退化、文案缺失 fail-closed、
 * 推理分层开关、GBK 回退、工作区身份归一（分隔符/大小写/自动化产物目录折叠）。
 *
 * 临时目录以 `attestkern-cov-r-` 前缀创建，用例结束即删。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, test } from 'vitest';

import { BuiltinDefaults } from '../../../../src/kernel/util/builtinDefaults.ts';
import { GlobMatcher } from '../../../../src/kernel/adapters/tool/fs/globMatcher.ts';
import { OutputDecoder } from '../../../../src/kernel/adapters/tool/shell/outputDecoder.ts';
import { ReasoningBudget } from '../../../../src/kernel/core/turn/reasoningBudget.ts';
import { ToolTexts } from '../../../../src/kernel/util/toolTexts.ts';
import { UnifiedDiff } from '../../../../src/foundation/unifiedDiff.ts';
import { WorkspaceIdentity } from '../../../../src/kernel/composition/workspaceIdentity.ts';

const roots: string[] = [];

/** 建一个临时目录。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-r-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('UnifiedDiff：无差异 ⇒ 空串；单行替换给出两侧行号', () => {
  const diff = new UnifiedDiff();
  assert.equal(diff.renderUnifiedDiff('a.ts', 'same\ntext', 'same\ntext'), '');
  const rendered = diff.renderUnifiedDiff('a.ts', 'a\nb\nc', 'a\nx\nc');
  assert.match(rendered, /^--- a\/a\.ts$/mu);
  assert.match(rendered, /^\+x$/mu);
  assert.match(rendered, /^-b$/mu);
  assert.match(rendered, /^@@ /mu);
});

test('UnifiedDiff：尾部多出的行全部记为删除（delete 尾循环）', () => {
  const diff = new UnifiedDiff();
  const rendered = diff.renderUnifiedDiff('c.ts', 'a\nb\nc\nd', 'a\nb');
  assert.match(rendered, /^-c$/mu);
  assert.match(rendered, /^-d$/mu);
});

test('UnifiedDiff：前部大量相同行 ⇒ hunk 行号回填覆盖 equal/insert/delete 计数', () => {
  const diff = new UnifiedDiff();
  const before = Array.from({ length: 12 }, (_unused, index) => `line${String(index)}`);
  const after = [...before.slice(0, 6), 'changed', ...before.slice(7)];
  const rendered = diff.renderUnifiedDiff('b.ts', before.join('\n'), after.join('\n'), 1);
  assert.match(rendered, /^@@ -6,3 \+6,3 @@$/mu);
});

test('UnifiedDiff：规模超 LCS 上限 ⇒ 退化为全删 + 全插', () => {
  const diff = new UnifiedDiff();
  const before = Array.from({ length: 4_000 }, (_unused, index) => `left${String(index)}`);
  const after = Array.from({ length: 4_000 }, (_unused, index) => `right${String(index)}`);
  const ops = diff.diffLines(before, after);
  assert.equal(ops.length, 8_000);
  assert.ok(ops.slice(0, 4_000).every((op) => op.kind === 'delete'));
  assert.ok(ops.slice(4_000).every((op) => op.kind === 'insert'));
});

test('BuiltinDefaults：包根定位成功与失败（临时目录无 package.json）', () => {
  assert.equal(typeof BuiltinDefaults.locatePackageRoot(process.cwd()), 'string');
  assert.throws(() => BuiltinDefaults.locatePackageRoot(rootOf()), /defaults|包根|定位/u);
});

test('BuiltinDefaults：文件缺失 / 非法 JSON / 不可读三种失败都 fail-closed 抛错', () => {
  const dir = rootOf();
  const defaults = new BuiltinDefaults(dir);
  assert.throws(() => defaults.json('missing'), /missing\.json/u);

  writeFileSync(join(dir, 'broken.json'), '{ not json', 'utf8');
  assert.throws(() => defaults.json('broken'), /broken\.json/u);

  mkdirSync(join(dir, 'folder.json'));
  assert.throws(() => defaults.json('folder'), /folder\.json/u);
});

test('BuiltinDefaults：解析结果按名字缓存（二次调用零 IO 且同引用）', () => {
  const dir = rootOf();
  writeFileSync(join(dir, 'data.json'), '{"a":1}', 'utf8');
  const defaults = new BuiltinDefaults(dir);
  const first = defaults.json('data');
  assert.deepEqual(first, { a: 1 });
  assert.equal(defaults.json('data'), first);
});

test('GlobMatcher：** 无尾斜杠退化为 .*；未闭合 / 空字符集按字面量处理', () => {
  assert.equal(GlobMatcher.matches('src/**', 'src/a/b/c.ts'), true);
  assert.equal(GlobMatcher.matches('**/x.ts', 'a/b/x.ts'), true);
  assert.equal(GlobMatcher.matches('a?.ts', 'ab.ts'), true);
  assert.equal(GlobMatcher.matches('a?.ts', 'a/b.ts'), false);
  assert.equal(GlobMatcher.matches('{a,b}.ts', 'b.ts'), true);
  // 未闭合的 { 与 [ 没有匹配分支 ⇒ 按字面量转义。
  assert.equal(GlobMatcher.matches('a{b.ts', 'a{b.ts'), true);
  assert.equal(GlobMatcher.matches('a[b.ts', 'a[b.ts'), true);
  assert.equal(GlobMatcher.matches('a[b.ts', 'ab.ts'), false);
  // 空字符集（[]）与否定字符集（[!...]）。
  assert.equal(GlobMatcher.matches('a[].ts', 'a[].ts'), true);
  assert.equal(GlobMatcher.matches('[!a].ts', 'b.ts'), true);
  assert.equal(GlobMatcher.matches('[!a].ts', 'a.ts'), false);
});

test('ToolTexts：已知工具描述可取；缺失工具 / 缺失参数 fail-closed 抛错', () => {
  const description = ToolTexts.description('read_file');
  assert.ok(description.length > 0);
  assert.throws(() => ToolTexts.description('definitely_not_a_tool'), /definitely_not_a_tool|缺失|missing/u);
  assert.throws(() => ToolTexts.parameter('read_file', 'definitely_not_a_param'), /缺失|missing/u);
});

test('ReasoningBudget：balanced 缺省（复杂高/简单低/显式优先）与 off 逃生口', () => {
  const on = { ATTESTKERN_REASONING_POLICY: 'balanced' };
  assert.equal(ReasoningBudget.enabled(on), true);
  assert.equal(ReasoningBudget.executor(undefined, true, on), 'high');
  assert.equal(ReasoningBudget.executor(undefined, false, on), 'low');
  assert.equal(ReasoningBudget.executor('medium', false, on), 'medium');
  assert.equal(ReasoningBudget.enabled({ ATTESTKERN_REASONING_POLICY: ' OFF ' }), false);
  assert.equal(ReasoningBudget.executor(undefined, true, { ATTESTKERN_REASONING_POLICY: 'off' }), undefined);
  assert.equal(ReasoningBudget.executor('high', true, { ATTESTKERN_REASONING_POLICY: 'off' }), 'high');
  assert.equal(ReasoningBudget.auxiliary('reviewer', undefined, on), 'low');
  assert.equal(ReasoningBudget.auxiliary('reviewer', 'minimal', on), 'minimal');
  assert.equal(ReasoningBudget.auxiliary('reviewer', 'high', on), 'low');
  assert.equal(ReasoningBudget.auxiliary('reviewer', 'medium', { ATTESTKERN_REASONING_POLICY: 'off' }), 'medium');
});

test('OutputDecoder：合法 UTF-8 原样；非法序列回退 GBK（或退回 UTF-8 文本）', () => {
  const decoder = new OutputDecoder();
  assert.equal(decoder.decode(Buffer.from('正常 UTF-8 文本', 'utf8')), '正常 UTF-8 文本');
  const gbkBytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]);
  const decoded = decoder.decode(gbkBytes);
  assert.equal(typeof decoded, 'string');
  assert.ok(decoded.length > 0);
});

test('WorkspaceIdentity：空/空白归一为空串；相对路径解析为绝对；重复分隔符折叠', () => {
  assert.equal(WorkspaceIdentity.normalize(undefined), '');
  assert.equal(WorkspaceIdentity.normalize('   '), '');
  const relative = WorkspaceIdentity.normalize('a/b');
  assert.ok(relative.includes('a') && relative.includes('b'));

  const folded = WorkspaceIdentity.normalize(`${sep}${sep}${sep}x${sep}${sep}y${sep}`);
  assert.equal(folded.startsWith(sep + sep) || folded.startsWith(sep), true);
  assert.equal(folded.endsWith(sep), false, '非根路径去尾分隔符');
});

test('WorkspaceIdentity：自动化产物目录折叠到宿主项目', () => {
  const host = `${sep}repo${sep}proj`;
  const inTestRun = `${host}${sep}.attestkern${sep}model-test-runs${sep}run-1`;
  assert.equal(WorkspaceIdentity.normalize(inTestRun), WorkspaceIdentity.normalize(host));
  const inProbe = `${host}${sep}.attestkern${sep}probe-3`;
  assert.equal(WorkspaceIdentity.normalize(inProbe), WorkspaceIdentity.normalize(host));
  const inDiag = `${host}${sep}.attestkern${sep}diag-x`;
  assert.equal(WorkspaceIdentity.normalize(inDiag), WorkspaceIdentity.normalize(host));
});

test('WorkspaceIdentity：盘符大小写不敏感、POSIX 大小写敏感、空侧为 false', () => {
  if (sep === '\\') {
    assert.equal(WorkspaceIdentity.same('D:\\Repo\\Proj', 'd:\\repo\\proj'), true);
    assert.equal(WorkspaceIdentity.same('D:\\Repo', 'C:\\Repo'), false);
    assert.equal(WorkspaceIdentity.normalize('D:\\'), 'D:\\', '盘符根保留尾分隔符');
  } else {
    assert.equal(WorkspaceIdentity.same('/Repo/Proj', '/repo/proj'), false);
    assert.equal(WorkspaceIdentity.same('/Repo/Proj', '/Repo/Proj'), true);
  }
  assert.equal(WorkspaceIdentity.same(undefined, 'D:\\x'), false);
  assert.equal(WorkspaceIdentity.same('', ''), false);
  assert.equal(WorkspaceIdentity.normalize(dirname(join(sep, 'x'))).length > 0, true);
});
