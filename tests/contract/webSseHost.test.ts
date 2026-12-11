/**
 * M74：宿主侧 SSE/Web 对接面的端到端回归。
 *
 * 真脚本 `scripts/webSseSmoke.ts` 起回环宿主（静态 UI + 内核 WorkbenchServer），
 * 走完「POST task → SSE 回放/直播 → pendingAsk → answers → 最终 state」。本用例只做
 * CLI 级断言：脚本退出码 + 关键观测（帧数/事件类型/最终回复）。
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/webSseSmoke.ts', import.meta.url));
const execute = promisify(execFile);

test(
  'M74：Web SSE 宿主端到端冒烟（SSE 直播 + 提问桥 + 最终投影）',
  async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'attestkern-web-sse-'));
    try {
      const { stdout } = await execute(process.execPath, [SCRIPT], {
        cwd: workspace,
        encoding: 'utf8',
        timeout: 50_000,
      });
      assert.match(stdout, /\[web:sse\] OK/u);
      assert.match(stdout, /SSE \d+ 帧/u);
      assert.match(stdout, /assistant/u);
      assert.match(stdout, /tool_result/u);
      assert.match(stdout, /完成：已按用户选择 A 部署/u);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
  { timeout: 60_000 },
);
