import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { SandboxAction } from '../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';

/** 在测试专用目录中声明零额外隔离要求。保留被测端口决策，不声称任何系统隔离能力。 */
export class TrustedCommandSandbox implements SandboxPort {
  public static readonly policy = { trust: 'trusted', policyVersion: 'fixture-v1', required: [] } as const;

  public constructor(private readonly inner: SandboxPort, private readonly workspaceRoot: string) {}

  public get name(): string {
    return this.inner.name;
  }

  public check(action: SandboxAction) {
    return this.inner.check(action);
  }

  public wrapCommand(command: string, cwd: string): string {
    return this.inner.wrapCommand ? this.inner.wrapCommand(command, cwd) : command;
  }

  public isolationEvidence() {
    return { workspaceRoot: this.workspaceRoot, backend: this.name, policyVersion: TrustedCommandSandbox.policy.policyVersion,
      platform: process.platform, expiresAtMs: Number.MAX_SAFE_INTEGER, axes: {} };
  }
}
