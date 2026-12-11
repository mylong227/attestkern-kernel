/**
 * 报告文案目录（`defaults/report-texts.json`）的配置化判据（2026-11-08 文案外置）。
 *
 * 覆盖：沙箱能力表 / 工作区信任报告 / 模型能力卡——三份**人读报告**的固定文案。
 * 断言：
 *  1. 模板渲染逐字（占位符替换后不残留 `{name}`）；
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ReportTexts } from '../../src/kernel/util/reportTexts/reportTexts.ts';


test('report-texts：三段齐全且模板渲染逐字', () => {
  assert.equal(
    ReportTexts.sandboxCapability('tableTitle'),
    '沙箱后端能力表（本机真机可达性自述）',
  );
  assert.equal(
    ReportTexts.sandboxCapability('restrictedBasis', { elevation: '未' }).endsWith('当前进程未提权'),
    true,
  );
  assert.equal(
    ReportTexts.workspaceTrust('entry', {
      key: 'sandbox',
      summary: 'passthrough',
      source: 'project',
      reason: ReportTexts.workspaceTrust('reasonUntrusted'),
    }),
    '  - sandbox = passthrough（project，未信任）',
  );
  assert.equal(
    ReportTexts.modelProbe('row', { mark: '✓', title: '基础补全', detail: 'ok' }),
    '  ✓ 基础补全：ok',
  );
});

test('report-texts：渲染后不残留占位符', () => {
  const rendered = [
    ReportTexts.sandboxCapability('osMissingBasis', { platform: 'linux', binary: 'bwrap' }),
    ReportTexts.workspaceTrust('untrustedHeader', { tag: '[workspace-trust]', workspace: 'W' }),
    ReportTexts.modelProbe('detailParallelPartial', { count: '1', names: '无' }),
  ];
  for (const text of rendered) {
    assert.equal(/(?<!\$)\{[A-Za-z][A-Za-z0-9]*\}/u.test(text), false, `渲染后不得残留占位符：${text}`);
  }
});
