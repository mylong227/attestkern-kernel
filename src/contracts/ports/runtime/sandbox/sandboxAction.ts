import type { SandboxActionKind } from './sandboxActionKind.ts';

/** 沙箱待裁决动作。 */
export interface SandboxAction {
  readonly kind: SandboxActionKind;
  readonly target: string;
  /** 通用工具仍按原有命令策略裁决，但本次请求不直接创建进程。 */
  readonly toolInvocation?: true;
}
