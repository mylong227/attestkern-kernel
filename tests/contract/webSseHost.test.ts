/**
 * M74：宿主侧 SSE/Web 对接面的端到端回归。
 *
 * 真脚本 `scripts/webSseSmoke.mjs` 起回环宿主（静态 UI + 内核 WorkbenchServer），
 * 走完「POST task → SSE 回放/直播 → pendingAsk → answers → 最终 state」。本用例只做
 * CLI 级断言：脚本退出码 + 关键观测（帧数/事件类型/最终回复）。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/webSseSmoke.mjs');

test(
  'M74：Web SSE 宿主端到端冒烟（SSE 直播 + 提问桥 + 最终投影）',
  () => {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    assert.match(stdout, /\[web:sse\] OK/u);
    assert.match(stdout, /SSE \d+ 帧/u);
    assert.match(stdout, /assistant/u);
    assert.match(stdout, /tool_result/u);
    assert.match(stdout, /完成：已按用户选择 A 部署/u);
  },
  { timeout: 60_000 },
);
