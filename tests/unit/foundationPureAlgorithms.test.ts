/**
 * 阶段3步骤3.4 契约：纯算法符号归位 foundation 的边界与行为回归。
 *
 * 旧 kernel 薄 facade 已在阶段 5 退役，这里验证 foundation 真源直接可用：
 *  1. foundation 是纯算法叶子：不 import kernel/protocols 运行时实现
 *     （archCheck 已机检跨层边，本测试补源码级断言）。
 *  2. protocols 不再 import kernel 内部路径（HostFacade 大工程后边界只收不扩）。
 *  3. WorkflowStepResults 完成判定仍委托 foundation 单一口径（行为等价）。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'vitest';

import { WorkflowStepResults } from '../../src/kernel/autonomy/workflowStepResults.ts';

import { WorkflowCompletion } from '../../src/foundation/workflowCompletion.ts';

const ROOT = resolve('.');
const SRC = join(ROOT, 'src');

test('foundation 源码不含对 kernel/protocols 的运行时 import', () => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) files.push(full);
    }
  };
  walk(join(SRC, 'foundation'));
  assert.ok(files.length >= 14, `foundation 至少 14 个文件（实际 ${files.length}）`);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      // 仅运行时 import 计数；import type / export type 不产生依赖
      if (/^\s*import\s+(?!type\b)/.test(line) && /\/(kernel|protocols)\//.test(line)) {
        assert.fail(`${relative(ROOT, file)} 运行时 import 了 kernel/protocols：${line.trim()}`);
      }
    }
  }
});

test('WorkflowStepResults 的完成判定委托 foundation 单一口径（行为等价）', () => {
  const cases = [
    { interrupted: false, persisted: true },
    { interrupted: true, persisted: true },
    { interrupted: false, persisted: false },
  ] as const;
  for (const value of cases) {
    assert.equal(WorkflowStepResults.recoveryReason(value), WorkflowCompletion.recoveryReason(value));
    assert.equal(WorkflowStepResults.isIncomplete(value), WorkflowCompletion.isIncomplete(value));
  }
  assert.equal(
    WorkflowStepResults.isIncomplete({ truncated: true, aborted: false, verificationState: undefined }),
    WorkflowCompletion.isIncomplete({ truncated: true, aborted: false, verificationState: undefined }),
  );
});

test('protocols 不再 import kernel 内部路径（边界只收不扩）', () => {
  const protocolsDir = join(SRC, 'protocols');
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.ts')) files.push(full);
    }
  };
  walk(protocolsDir);
  let checks = 0;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
      const spec = line.match(/\bfrom\s+['"](\.[^'"]+)['"]/)?.[1];
      if (spec === undefined) continue;
      const target = join(dirname(file), spec).split('\\').join('/');
      assert.ok(
        !target.includes('/kernel/'),
        `${relative(ROOT, file)} 仍从 kernel 内部导入：${spec}`,
      );
      checks += 1;
    }
  }
  assert.ok(checks > 0, 'protocols 目录未扫描到任何相对 import（遍历回归？）');
});
