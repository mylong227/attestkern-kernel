/**
 * 长时程验证命令的沙箱门禁（2026-11-22 收敛）：
 * 旧实现直接 `VerifyCommandRunner.run`，是「每个副作用都过门禁」之外的一条旁路；
 * 现在配置了 sandbox 就先裁决，拒绝即不执行。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { SandboxAction } from '../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../src/contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import { LongHorizonProtocol } from '../../src/kernel/autonomy/longHorizonProtocol.ts';

/** 记录裁决动作并恒拒的沙箱。 */
class DenyingSandbox implements SandboxPort {
  public readonly name = 'deny-test';
  public checked: string | undefined;

  public async check(action: SandboxAction): Promise<SandboxDecision> {
    this.checked = `${action.kind}:${action.target}`;
    return { allowed: false, reason: 'verify denied by test', category: 'os' };
  }
}

test('long-horizon verify：沙箱拒绝 ⇒ 不执行命令，如实回报 ran:false', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-lh-verify-'));
  const sandbox = new DenyingSandbox();
  try {
    const protocol = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'verify-gate',
      verifyCommand: 'echo should-not-run',
      sandbox,
    });
    protocol.ensure();
    const result = await protocol.verify({ force: true });
    assert.equal(result.ran, false);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /verify denied by test/);
    assert.equal(sandbox.checked, 'command:echo should-not-run');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
