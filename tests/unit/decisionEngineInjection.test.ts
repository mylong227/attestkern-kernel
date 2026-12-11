/**
 * 契约测试：决策引擎的注入缝（`decisionEnginePort`）。
 *
 * 背景（2026-11-03）：`adapters/laya` 已迁回应用仓库，内核不再内置厂商绑定实现。
 * 此时最容易出现的缺陷是「配置了 decisionEngine.mode 却没生效」——配置被静默丢弃。
 * 本文件把这条边界钉死：
 *  - mode 非 off 且未注入实现 ⇒ **构建期报错**（不是静默忽略）；
 *  - mode 非 off 且注入了实现 ⇒ 正常构建；
 *  - mode off / 未配置 ⇒ 不注入也能构建（零行为）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import type { DecisionEngine } from '../../src/contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { AttestConfig } from '../../src/contracts/ports/config/attestConfig.ts';
import { AutoApproval, ConfigFactory, MemoryStorage, MockModel, PassthroughSandbox, SilentEventPort } from '../../src/index.ts';
/** 最小决策引擎替身：始终「不可用」，让调用方回落（fail-open 语义）。 */
const stubEngine: DecisionEngine = {
  name: 'stub',
  isAvailable: () => true,
  decide: async () => ({ available: false, answers: {} }),
};

/** 造一份最小可构建配置（不触碰磁盘上的真实工程）。 */
const buildWith = (extra: Partial<AttestConfig>): void => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-decision-'));
  try {
    // base 含全部必填字段；extra 故意可覆盖同名字段（TS2783 的本意用法——组合后断言）。
    const base = {
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    } satisfies AttestConfig;
    ConfigFactory.build({ ...base, ...extra });
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

test('decisionEngine.mode 非 off 但未注入实现 ⇒ 构建期报错（不静默丢弃配置）', () => {
  assert.throws(
    () => buildWith({ decisionEngine: { mode: 'shadow' } }),
    /decisionEnginePort/u,
    '缺实现却被静默接受 = 用户以为开了引擎，实际零行为',
  );
});

test('decisionEngine.mode 非 off 且注入实现 ⇒ 正常构建', () => {
  assert.doesNotThrow(() =>
    buildWith({ decisionEngine: { mode: 'enforce' }, decisionEnginePort: stubEngine }),
  );
});

test('decisionEngine 缺省 / off ⇒ 不注入实现也能构建（零行为）', () => {
  assert.doesNotThrow(() => buildWith({ decisionEngine: { mode: 'off' } }));
  assert.doesNotThrow(() => buildWith({}));
});
