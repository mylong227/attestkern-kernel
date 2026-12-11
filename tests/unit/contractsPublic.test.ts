/**
 * `@attestkern/kernel/contracts` 语义桶判据：值导出可用、核心类型名可从桶导入。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AttestError } from '../../src/contracts/public.ts';
import type {
  AgentPort,
  ApprovalPort,
  ResolvedConfig,
  SandboxPort,
  ToolPort,
} from '../../src/contracts/public.ts';

test('contracts 桶：AttestError 值导出可用', () => {
  assert.equal(typeof AttestError, 'function');
});

test('contracts 桶：核心端口/配置类型名可导入（编译期约束）', () => {
  const names: readonly string[] = [
    'AgentPort' satisfies keyof { AgentPort: AgentPort },
    'ApprovalPort' satisfies keyof { ApprovalPort: ApprovalPort },
    'SandboxPort' satisfies keyof { SandboxPort: SandboxPort },
    'ToolPort' satisfies keyof { ToolPort: ToolPort },
    'ResolvedConfig' satisfies keyof { ResolvedConfig: ResolvedConfig },
  ];
  assert.equal(names.length, 5);
});
