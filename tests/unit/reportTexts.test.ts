/**
 * 报告文案目录（`defaults/report-texts.json`）的配置化判据（2026-11-08 文案外置）。
 *
 * 覆盖：沙箱能力表 / 工作区信任报告 / 模型能力卡——三份**人读报告**的固定文案。
 * 两类断言：
 *  1. 模板渲染逐字（占位符替换后不残留 `{name}`）；
 *  2. 源码剥注释后不再出现文案字面量（反硬编码）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { ReportTexts } from '../../src/kernel/util/reportTexts.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** 读取源码并剥注释（复用门禁脚本的同一实现）。 */
const codeOf = async (relativePath: string): Promise<string> => {
  const gate = await GateScriptLoader.load<{ StyleCheck: { stripComments(text: string): string } }>(
    REPO,
    'scripts/styleCheck.mjs',
  );
  return gate.StyleCheck.stripComments(readFileSync(`${REPO}/${relativePath}`, 'utf8'));
};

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

test('反硬编码：报告类文案只在 defaults/report-texts.json 里', async () => {
  const cases: readonly (readonly [string, readonly string[]])[] = [
    [
      'src/kernel/adapters/sandbox/sandboxCapabilityTable.ts',
      ['沙箱后端能力表（本机真机可达性自述）', '纯直通（不做任何隔离）', '容器共享宿主内核'],
    ],
    [
      'src/kernel/config/workspaceTrust.ts',
      ['工作区未信任', '以下配置已忽略', '确认可信后重跑'],
    ],
    [
      'src/kernel/config/workspaceTrustStore.ts',
      ['trust.json 已损坏', 'trust.json 不可读', '信任记录'],
    ],
    [
      'src/kernel/adapters/model/modelCapabilityProbe.ts',
      ['模型能力卡：', '结论：无阻断项', '一次发出', '该端口未实现 stream()'],
    ],
  ];
  for (const [path, literals] of cases) {
    const code = await codeOf(path);
    for (const literal of literals) {
      assert.equal(code.includes(literal), false, `${path} 不得再硬编码文案：${literal}`);
    }
  }
});
