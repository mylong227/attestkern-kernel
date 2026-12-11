/**
 * 单元测试：固定文案目录（defaults/harness-texts.json）加载、模板渲染与缺口检查。
 *
 * 文案外置后最容易出现的回归是「JSON 少一段 / 模板变量名打错」，本判据把两者都钉住：
 * 形状守卫 fail-closed；渲染后不得残留 `{placeholder}`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { HarnessTexts } from '../../src/kernel/util/harnessTexts/harnessTexts.ts';

test('harness-texts: 五段数据齐全且可加载', () => {
  const data = HarnessTexts.load();
  assert.ok(data.prompts.codingAgent.length > 10);
  assert.ok(Object.keys(data.loopNudges).length >= 7);
  assert.ok(Object.keys(data.completion).length >= 7);
  assert.ok(data.planning.directive.length > 0);
  assert.ok(data.resume.guidance.length > 0);
});

test('harness-texts: 系统提示按平台方言渲染且无未替换占位符', () => {
  const win = HarnessTexts.codingAgent('win32', 'cmd.exe');
  assert.ok(win.includes('cmd.exe'));
  assert.ok(win.includes('不是 bash/POSIX'));
  const posix = HarnessTexts.codingAgent('linux', '/bin/sh');
  assert.ok(posix.includes('/bin/sh'));
  assert.ok(posix.includes('POSIX'));
  for (const text of [win, posix]) {
    assert.equal(
      /(?<!\$)\{[A-Za-z][A-Za-z0-9]*\}/u.test(text),
      false,
      '渲染后不得残留模板占位符（`${PIPESTATUS}` 是 shell 字面量，不算）',
    );
  }
});

test('harness-texts: 完成闸门/规划/续跑模板变量被替换', () => {
  assert.ok(HarnessTexts.loopNudge('exact-repeat').includes('失控预警'));
  const blocked = HarnessTexts.completion('gateBlocked', { digest: 'DIGEST-X' });
  assert.ok(blocked.includes('DIGEST-X'));
  assert.equal(/\{digest\}/u.test(blocked), false);
  assert.ok(HarnessTexts.planningDirective('多文件').includes('多文件'));
  assert.ok(HarnessTexts.resumeGuidance('').includes('续跑'));
  assert.equal(HarnessTexts.completedSuffix(''), '');
  assert.ok(HarnessTexts.completedSuffix('- write_file a.ts').includes('write_file a.ts'));
});

test('harness-texts: Guardian 审查提示按数据渲染且无未替换占位符', () => {
  const system = HarnessTexts.guardian('systemRule');
  assert.ok(system.split('\n').length >= 6);
  assert.ok(system.includes('不可信数据'));
  const tool = HarnessTexts.guardian('toolLine', { tool: 'shell' });
  assert.equal(tool, '工具: shell');
  const truncated = HarnessTexts.guardian('argsTruncated', { preview: 'PATCH', length: '6000' });
  assert.ok(truncated.includes('PATCH') && truncated.includes('6000'));
  for (const text of [system, tool, truncated]) {
    assert.equal(
      /(?<!\$)\{[A-Za-z][A-Za-z0-9]*\}/u.test(text),
      false,
      '渲染后不得残留模板占位符',
    );
  }
});
