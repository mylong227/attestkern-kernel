/**
 * 浏览器进程收尾的**行为判据**（2026-11-10 机检硬化）。
 *
 * 旧判据只 grep `chromeProcess.ts` 源码：把 `BrowserProcessQuery` 换回硬编码 `chrome.exe`
 * 但保留注释字符串，仍会绿。现在直接断言纯函数产物：过滤器由 executable 派生、
 * 解析只命中本会话 user-data-dir、坏输出安全返回空。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BrowserProcessQuery } from '../../src/kernel/adapters/browser/browserProcessQuery.ts';

test('进程过滤器由 executable 派生（Edge 不得被硬编码成 chrome.exe）', () => {
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.equal(BrowserProcessQuery.processNameOf(edge), 'msedge.exe');
  const script = BrowserProcessQuery.scriptFor(edge);
  assert.match(script, /Name='msedge\.exe'/u);
  assert.ok(!script.includes("Name='chrome.exe'"), '不得硬编码 chrome.exe');
});

test('CIM 输出解析：单对象/数组、大小写不敏感、只命中本会话 user-data-dir', () => {
  const marker = 'C:\\Temp\\AttestKernel\\Profile';
  const single = BrowserProcessQuery.pidsFrom(
    JSON.stringify({
      ProcessId: 42,
      CommandLine: `"msedge.exe" --user-data-dir=${marker.toLowerCase()} --headless`,
    }),
    marker,
  );
  assert.deepEqual(single, [42]);

  const list = BrowserProcessQuery.pidsFrom(
    JSON.stringify([
      { ProcessId: 7, CommandLine: `--user-data-dir=${marker} --type=renderer` },
      { ProcessId: 8, CommandLine: '--user-data-dir=C:\\Other\\Profile' },
      { ProcessId: 0, CommandLine: `--user-data-dir=${marker}` },
      { ProcessId: 'x', CommandLine: `--user-data-dir=${marker}` },
    ]),
    marker,
  );
  assert.deepEqual(list, [7], '只保留本会话且 pid 合法的进程');
});

test('坏输出/空输出安全返回空（清理失败不抛给调用方）', () => {
  assert.deepEqual(BrowserProcessQuery.pidsFrom('', 'C:\\x'), []);
  assert.deepEqual(BrowserProcessQuery.pidsFrom('{not-json', 'C:\\x'), []);
  assert.deepEqual(BrowserProcessQuery.pidsFrom('null', 'C:\\x'), []);
});
