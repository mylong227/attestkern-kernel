/**
 * 外溢失败不得把成功工具改写为失败（2026-11-08 审计 P2 回归）。
 *
 * 旧实现 `ToolResultPipeline.prepare` 直接 `await this.spiller.apply(...)`：磁盘抖动/配额满
 * 会让 prepare 抛错，`StepToolExecutor` 的 catch 随即暂存 `ok:false, error:"工具执行异常: …"`
 * ——一个**副作用已经落地**的成功工具被改成失败（模型据此过时重试，监督内核收到假失败）。
 * 外溢与附件外置同属旁路优化：失败只告警并降级为「不截断」。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolResultPipeline } from '../../src/kernel/core/loop/toolResultPipeline.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolResultSpillerPort } from '../../src/contracts/ports/context/toolResultSpillerPort.ts';

/** 恒抛错的外溢器（模拟磁盘写满）。 */
class ExplodingSpiller implements ToolResultSpillerPort {
  public attempts = 0;

  /**
   * @returns 恒抛错。
   * @throws Error 模拟外溢落盘失败。
   */
  public async apply(): Promise<ToolResult> {
    this.attempts += 1;
    throw new Error('ENOSPC: no space left on device');
  }
}

test('外溢抛错：结果仍为 ok、输出保留且已打码', async () => {
  const spiller = new ExplodingSpiller();
  const pipeline = new ToolResultPipeline({ spiller });
  const output = '写入成功；token=sk-abcdefghijklmnopqrstuvwxyz123456';

  const prepared = await pipeline.prepare('write_file', { callId: 'c1', ok: true, output }, 's1');

  assert.equal(spiller.attempts, 1, '外溢器确实被调用过（否则测不到失败路径）');
  assert.equal(prepared.result.ok, true, '外溢失败不得把成功工具改成失败');
  assert.ok(prepared.result.output !== undefined, '成功输出必须保留（不得丢成 undefined）');
  assert.ok(
    prepared.result.output.includes('写入成功'),
    '外溢失败只降级为「不截断」，正文必须保留',
  );
  assert.ok(
    !prepared.result.output.includes('sk-abcdefghijklmnopqrstuvwxyz123456'),
    '保留的仍是打码后的结果（外溢失败不得回退到未打码原文）',
  );
  assert.equal(prepared.result.error, undefined, '不得凭空补失败原因');
});
