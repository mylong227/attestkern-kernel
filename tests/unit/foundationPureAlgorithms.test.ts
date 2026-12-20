/**
 * 阶段3步骤3.4-a/3.4-c1 契约：纯算法符号归位 foundation 的行为等价与边界防回归。
 *
 * 三条不变量：
 *  1. 旧 kernel 路径（facade）与 foundation 新路径是**同一实现**（同一类对象），
 *     行为等价无需重新验证——identity 相等即证明 facade 零改写。
 *  2. foundation 是纯算法叶子：不 import kernel/protocols/contracts 运行时实现
 *     （archCheck 已机检跨层边，本测试补源码级断言）。
 *  3. protocols 不再从 protocolsSupport 直连这批纯算法符号（防回归：边界只能收窄）。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { test } from 'vitest';

import { ConfigSections as ConfigSectionsFacade } from '../../src/kernel/config/configSections.ts';
import { ENV as EnvFacade } from '../../src/kernel/config/kernelEnv.ts';
import { ApprovalSuspendedError as ApprovalSuspendedErrorFacade } from '../../src/kernel/core/approvalSuspendedError.ts';
import { WorkflowStepResults } from '../../src/kernel/autonomy/workflowStepResults.ts';
import { Canonical as CanonicalFacade } from '../../src/kernel/context/canonical.ts';
import { CancelledError as CancelledErrorFacade } from '../../src/kernel/core/loop/cancelledError.ts';
import { StepCancellation as StepCancellationFacade } from '../../src/kernel/core/loop/stepCancellation.ts';
import { JsonRpc as JsonRpcFacade, jsonRpc as jsonRpcFacade } from '../../src/kernel/rpc/jsonRpc.ts';
import { PendingRequests as PendingRequestsFacade } from '../../src/kernel/util/concurrency/pendingRequests.ts';
import { CancellationClassifier as CancellationClassifierFacade } from '../../src/kernel/util/cancellationClassifier.ts';
import { ErrorMessage as ErrorMessageFacade } from '../../src/kernel/util/errorMessage.ts';
import { SecretRedactor as SecretRedactorFacade } from '../../src/kernel/util/secretRedactor.ts';
import { Shape as ShapeFacade } from '../../src/kernel/util/shapeGuard/shape.ts';

import { ApprovalSuspendedError } from '../../src/contracts/errors/approvalSuspendedError.ts';
import { ConfigSections } from '../../src/contracts/ports/config/configSections.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { Canonical } from '../../src/foundation/canonical.ts';
import { CancelledError } from '../../src/foundation/cancelledError.ts';
import { CancellationClassifier } from '../../src/foundation/cancellationClassifier.ts';
import { ErrorMessage } from '../../src/foundation/errorMessage.ts';
import { JsonRpc, jsonRpc } from '../../src/foundation/jsonRpc.ts';
import { PendingRequests } from '../../src/foundation/concurrency/pendingRequests.ts';
import { SecretRedactor } from '../../src/foundation/secretRedactor.ts';
import { Shape } from '../../src/foundation/shape/shape.ts';
import { StepCancellation } from '../../src/foundation/stepCancellation.ts';
import { WorkflowCompletion } from '../../src/foundation/workflowCompletion.ts';

const ROOT = resolve('.');
const SRC = join(ROOT, 'src');

test('旧 kernel facade 与 foundation 实现是同一对象（行为等价由 identity 证明）', () => {
  assert.equal(ApprovalSuspendedErrorFacade, ApprovalSuspendedError);
  assert.equal(ConfigSectionsFacade, ConfigSections);
  assert.equal(EnvFacade, ENV);
  assert.equal(CanonicalFacade, Canonical);
  assert.equal(CancelledErrorFacade, CancelledError);
  assert.equal(CancellationClassifierFacade, CancellationClassifier);
  assert.equal(ErrorMessageFacade, ErrorMessage);
  assert.equal(JsonRpcFacade, JsonRpc);
  assert.equal(jsonRpcFacade, jsonRpc);
  assert.equal(SecretRedactorFacade, SecretRedactor);
  assert.equal(ShapeFacade, Shape);
  assert.equal(PendingRequestsFacade, PendingRequests);
  assert.equal(StepCancellationFacade, StepCancellation);
});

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

const PURE_SYMBOLS = [
  'Jcs', 'Shape', 'Canonical', 'SecretRedactor', 'ErrorMessage', 'CancelledError',
  'CancellationClassifier', 'jsonRpc', 'RpcMessage', 'RpcRequest', 'RpcResponse',
  'RpcNotification', 'RpcError', 'PendingRequests', 'StepCancellation',
  'ApprovalSuspendedError', 'WorkflowStepResults', 'Transport',
  'ENV', 'EnvName', 'ConfigSections',
];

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

test('protocols 不再从 protocolsSupport 直连纯算法符号（边界只收不扩）', () => {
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
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      if (!line.includes('protocolsSupport.ts')) continue;
      // 把 import 大括号里的符号逐字比对，命中即泄漏
      const brace = line.match(/\{([^}]+)\}/);
      const symbols = brace?.[1];
      if (symbols === undefined) continue;
      for (const sym of symbols.split(',').map((s) => s.trim())) {
        assert.ok(
          !PURE_SYMBOLS.includes(sym),
          `${relative(ROOT, file)} 仍从 protocolsSupport 导入纯算法符号 ${sym}`,
        );
      }
    }
  }
});
