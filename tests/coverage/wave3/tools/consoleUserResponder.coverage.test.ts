/**
 * 覆盖补测：`adapters/user/consoleUserResponder.ts`（stdin/stdout 交互式回答器）。
 *
 * `node:readline` 换成脚本化桩：不碰真终端。覆盖提问头 / 选项说明 / 单多选提示文案、
 * 编号与标签解析、多选忽略无效 token、单选自由输入、无选项整行 custom、异常时仍关闭接口。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  answers: [] as string[],
  prompts: [] as string[],
  closed: 0,
  failNext: false,
  lastOptions: undefined as unknown,
}));

vi.mock('node:readline', () => ({
  createInterface: (options: unknown) => {
    state.lastOptions = options;
    return {
      question: (prompt: string, callback: (raw: string) => void): void => {
        state.prompts.push(prompt);
        if (state.failNext) {
          state.failNext = false;
          throw new Error('readline boom');
        }
        callback(state.answers.shift() ?? '');
      },
      close: (): void => {
        state.closed += 1;
      },
    };
  },
}));

const { ConsoleUserResponder } = await import(
  '../../../../src/kernel/adapters/user/consoleUserResponder.ts'
);
const responder = new ConsoleUserResponder();

const reset = (answers: readonly string[]): void => {
  state.answers = [...answers];
  state.prompts = [];
  state.closed = 0;
  state.failNext = false;
};

test('name：固定为 console', () => {
  assert.equal(responder.name, 'console');
});

test('ask：多选按编号/标签解析，无效 token 忽略；提问文案带 header/说明/多选提示', async () => {
  reset(['1, 3, Beta, 99, 2', '  custom free text  ']);
  const answers = await responder.ask([
    {
      id: 'q1',
      question: '选择操作',
      header: '确认',
      multiSelect: true,
      options: [
        { label: 'Alpha', description: '第一条' },
        { label: 'Beta' },
        { label: 'Gamma' },
      ],
    },
    { id: 'q2', question: '补充说明' },
  ]);

  assert.deepEqual(answers, [
    { id: 'q1', selected: ['Alpha', 'Gamma', 'Beta'] },
    { id: 'q2', selected: [], custom: 'custom free text' },
  ]);
  assert.match(state.prompts[0] ?? '', /^\[确认\] 选择操作/);
  assert.match(state.prompts[0] ?? '', /1\. Alpha — 第一条/);
  assert.match(state.prompts[0] ?? '', /2\. Beta\n/);
  assert.match(state.prompts[0] ?? '', /可多选，输入编号（逗号分隔）/);
  assert.match(state.prompts[1] ?? '', /^补充说明\n> $/);
  assert.equal(state.closed, 1);
  const options = state.lastOptions as { input: unknown; output: unknown };
  assert.equal(options.input, process.stdin);
  assert.equal(options.output, process.stdout);
});

test('ask：单选按编号 / 精确标签；无法识别时整行计入 custom', async () => {
  reset([' 2 ', 'Alpha', '随便写点什么']);
  const answers = await responder.ask([
    { id: 'a', question: 'q', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
    { id: 'b', question: 'q', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
    { id: 'c', question: 'q', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
  ]);
  assert.deepEqual(answers, [
    { id: 'a', selected: ['Beta'] },
    { id: 'b', selected: ['Alpha'] },
    { id: 'c', selected: [], custom: '随便写点什么' },
  ]);
  assert.match(state.prompts[0] ?? '', /（输入编号）/);
});

test('ask：空输入 / 空 token / 越界编号（单选 ⇒ custom，多选 ⇒ 忽略）', async () => {
  reset(['', '1,,2,9', '9']);
  const answers = await responder.ask([
    { id: 'empty', question: 'q', options: [{ label: 'A' }, { label: 'B' }] },
    { id: 'multi', question: 'q', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] },
    { id: 'single', question: 'q', options: [{ label: 'A' }, { label: 'B' }] },
  ]);
  assert.deepEqual(answers, [
    { id: 'empty', selected: [] },
    { id: 'multi', selected: ['A', 'B'] },
    { id: 'single', selected: [], custom: '9' },
  ]);
});

test('ask：readline 抛错时接口仍被 close（finally），错误向上抛', async () => {
  reset(['1']);
  state.failNext = true;
  await assert.rejects(
    responder.ask([{ id: 'q', question: 'q', options: [{ label: 'A' }] }]),
    /readline boom/,
  );
  assert.equal(state.closed, 1);
});
