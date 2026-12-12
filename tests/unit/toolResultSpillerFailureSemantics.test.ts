/**
 * ToolResultSpiller 的失败路径语义（2026-12-12 CR5 P2 / R4-p14-3）。
 *
 * 判据：
 *  - 失败时 `error` 原文保留，绝不被 output 的预览覆盖；
 *  - 超阈值的 `output` 被替换为有界预览（不再原样撑大存档）；
 *  - 成功时 `error` 原样保留；其余机读字段（exitCode/errorCode）不被丢掉。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolResultSpiller } from '../../src/kernel/context/toolResultSpiller.ts';
import type { SpillPort } from '../../src/contracts/ports/memory/spill/spillPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

/** 记录被外溢内容的假端口。 */
class RecordingSpill implements SpillPort {
  public readonly name = 'recording';
  public readonly spilled: string[] = [];

  public async spill(content: string): Promise<{ id: string; bytes: number }> {
    this.spilled.push(content);
    return { id: `spill://rec/${String(this.spilled.length)}`, bytes: Buffer.byteLength(content, 'utf8') };
  }

  public async read(): Promise<undefined> {
    return undefined;
  }
}

const spillerOf = (port: SpillPort): ToolResultSpiller =>
  new ToolResultSpiller(port, { maxInlineBytes: 32, previewBytes: 64 });

test('失败结果：error 原文保留，output 被换成有界预览（不覆盖失败原因）', async () => {
  const port = new RecordingSpill();
  const result: ToolResult = {
    callId: 'c1',
    ok: false,
    output: 'X'.repeat(400),
    error: 'command exited with code 1',
    exitCode: 1,
    errorCode: 'execution-error',
  };

  const spilled = await spillerOf(port).apply('read_file', result, 's');

  assert.equal(spilled.ok, false);
  assert.equal(spilled.error, 'command exited with code 1', '失败原因必须原样保留');
  assert.match(spilled.output ?? '', /spill:\/\/rec\/1/u, 'output 换为带读回句柄的预览');
  assert.ok((spilled.output ?? '').length < 400, '预览必须有界');
  assert.equal(port.spilled[0], result.output, '被外溢的是超阈值的 output');
  assert.equal(spilled.exitCode, 1, '机读字段不得被丢弃');
  assert.equal(spilled.errorCode, 'execution-error');
});

test('失败且只有 error 超阈值：error 被它自己的预览替换（仍带读回句柄）', async () => {
  const port = new RecordingSpill();
  const result: ToolResult = { callId: 'c2', ok: false, error: 'E'.repeat(400) };

  const spilled = await spillerOf(port).apply('read_file', result, 's');

  assert.equal(spilled.ok, false);
  assert.match(spilled.error ?? '', /spill:\/\/rec\/1/u);
  assert.equal(spilled.output, undefined);
  assert.equal(port.spilled[0], 'E'.repeat(400));
});

test('成功结果：error 原样保留，超阈值 output 才外溢', async () => {
  const port = new RecordingSpill();
  const result: ToolResult = { callId: 'c3', ok: true, output: 'Y'.repeat(400), error: 'non-fatal note' };

  const spilled = await spillerOf(port).apply('read_file', result, 's');

  assert.match(spilled.output ?? '', /spill:\/\/rec\/1/u);
  assert.equal(spilled.error, 'non-fatal note');
});

test('都未超阈值：原样返回，不产生外溢副作用', async () => {
  const port = new RecordingSpill();
  const result: ToolResult = { callId: 'c4', ok: false, output: 'short', error: 'short reason' };

  const spilled = await spillerOf(port).apply('read_file', result, 's');

  assert.equal(spilled, result);
  assert.equal(port.spilled.length, 0);
});
