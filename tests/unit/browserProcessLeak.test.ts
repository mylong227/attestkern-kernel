/**
 * 浏览器进程收尾的漂移哨兵（2026-11-07 审计 P0）。
 *
 * `ChromeLocator` 会把 `msedge.exe` / `chromium` / `brave` 定位为合法浏览器，而收尾路径
 * 曾硬编码 `Name='chrome.exe'` ⇒ 用 Edge 时会话进程树永远杀不到（每次会话整树泄漏）。
 * 判据：进程名过滤器必须**由实际可执行文件派生**，源码里不得再出现硬编码的 chrome.exe 过滤。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('chromeProcess 的进程名过滤器由 executable 派生（不再硬编码 chrome.exe）', () => {
  const source = readFileSync(
    join(ROOT, 'src/kernel/adapters/browser/chromeProcess.ts'),
    'utf8',
  );
  assert.ok(
    source.includes('basename(this.options.executable)'),
    '进程名过滤器必须从实际可执行文件派生（msedge/chromium/brave 都是合法目标）',
  );
  assert.ok(
    !source.includes("Name=\\'chrome.exe\\'"),
    '不得再把 Win32_Process 过滤器写死成 chrome.exe',
  );
  assert.ok(source.includes('browserPidsOf'), '收尾扫描必须存在');
});
