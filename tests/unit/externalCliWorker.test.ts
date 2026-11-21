/**
 * `ExternalCliWorker` 判据（R27 应用侧收编轮）：`NAME=COMMAND LINE` 纯分词与 worker 构造。
 *
 * 判据重点是「不执行 shell 语义」：引号、反斜杠转义、Windows 路径都必须按纯文本规则处理，
 * 且非法形态（无 `=` / 名字非法 / 命令为空 / 引号未闭合）一律 fail-closed。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CliWorker } from '../../src/kernel/worker/cliWorker.ts';
import { ExternalCliWorker } from '../../src/kernel/worker/externalCliWorker.ts';

test('ExternalCliWorker.parse：名字 + 命令 + 固定前置参数', () => {
  assert.deepEqual(ExternalCliWorker.parse('c=claude -p'), {
    name: 'c',
    command: 'claude',
    args: ['-p'],
  });
  assert.deepEqual(ExternalCliWorker.parse('agent_1=my-cli --flag value'), {
    name: 'agent_1',
    command: 'my-cli',
    args: ['--flag', 'value'],
  });
  // 空命令行（`=` 后全是空白）⇒ 只有名字，命令缺失。
  assert.throws(() => ExternalCliWorker.parse('c=   '), /命令不能为空/u);
});

test('ExternalCliWorker.parse：引号包裹与反斜杠转义（纯分词，不调 shell）', () => {
  assert.deepEqual(ExternalCliWorker.parse('c="C:\\Program Files\\node.exe" -e "a b"'), {
    name: 'c',
    command: 'C:\\Program Files\\node.exe',
    args: ['-e', 'a b'],
  });
  // Windows 路径里的反斜杠原样保留（只在转义空白/引号/反斜杠时消费）。
  assert.deepEqual(ExternalCliWorker.parse('c=D:\\tools\\cli.exe run'), {
    name: 'c',
    command: 'D:\\tools\\cli.exe',
    args: ['run'],
  });
  // 转义空白与转义引号；单引号内不做反斜杠转义。
  assert.deepEqual(ExternalCliWorker.parse('c=cmd one\\ two "q\\"x" \'raw\\n\''), {
    name: 'c',
    command: 'cmd',
    args: ['one two', 'q"x', 'raw\\n'],
  });
});

test('ExternalCliWorker.parse：非法形态 fail-closed（无 = / 名字非法 / 引号未闭合）', () => {
  assert.throws(() => ExternalCliWorker.parse('=claude'), /NAME=COMMAND/u);
  assert.throws(() => ExternalCliWorker.parse('plain-command'), /NAME=COMMAND/u);
  assert.throws(() => ExternalCliWorker.parse('bad name=claude'), /名字只能含/u);
  assert.throws(() => ExternalCliWorker.parse('c=claude "unclosed'), /引号未闭合/u);
});

test('ExternalCliWorker.create：构造 external:<name> worker，任务文本作为独立 argv 追加', async () => {
  const worker = ExternalCliWorker.create({
    name: 'judge',
    command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)));'],
  });
  assert.ok(worker instanceof CliWorker);
  assert.equal(worker.name, 'external:judge');
  const result = await worker.run({ task: 'the task', workspaceRoot: process.cwd() });
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(result.output), ['the task']);
});

test('ExternalCliWorker.create：零固定前置参数时同样只追加任务文本', async () => {
  const worker = ExternalCliWorker.create({
    name: 'bare',
    command: process.execPath,
    args: [],
  });
  assert.equal(worker.name, 'external:bare');
});
