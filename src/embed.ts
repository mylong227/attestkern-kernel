/**
 * 嵌入子路径（`@attestkern/kernel/embed`），提供接入类型、A2A 协议与名片验证、存储租约和宿主工作流。
 *
 * `AttestKernel.create()` 本身在顶层（`@attestkern/kernel`，第 60 个公开符号）；本子路径导出
 * 同一实现的完整选项/句柄类型与 `AttestKernel` 类，供宿主在 TypeScript 里显式标注。
 *
 * ```ts
 * import { AttestKernel } from '@attestkern/kernel';
 * import type { AttestKernelInput } from '@attestkern/kernel/embed';
 *
 * const input: AttestKernelInput = { workspaceRoot: process.cwd(), model };
 * const kernel = await AttestKernel.create(input);
 * const result = await kernel.runTask('把端口改成 8787');
 * await kernel.close();
 * ```
 */
export { AttestKernel } from './kernel/bootstrap/attestKernel.ts';
export type { ForkPoint } from './contracts/ports/runtime/agent/forkPoint.ts';
export type { SessionView } from './contracts/ports/runtime/agent/sessionView.ts';
export type { SteeringReceipt } from './contracts/ports/runtime/agent/steeringReceipt.ts';
export type { SteeringRequest } from './contracts/ports/runtime/agent/steeringRequest.ts';
export type { CheckpointPreview } from './contracts/ports/runtime/checkpointManager/checkpointPreview.ts';
export type { FileRestoreConfirmation } from './contracts/ports/runtime/checkpointManager/fileRestoreConfirmation.ts';
export { A2aProtocol } from './protocols/a2a/a2aProtocol.ts';
export { A2aCardVerifier } from './protocols/a2a/a2aCardVerifier.ts';
export type { A2aAgentCard } from './contracts/ports/a2aAgentCard.ts';
export { AdapterCombinationGuard } from './kernel/security/adapterCombinationGuard.ts';
export { FileSessionLease } from './kernel/util/concurrency/fileSessionLease.ts';
export { WorkflowRunner } from './kernel/composition/workflowRunner.ts';
export type { WorkflowRunnerOptions, WorkflowStepBinding } from './kernel/autonomy/workflowRunner.ts';
export type { AttestKernelCapabilities, AttestKernelAuditBundle, AttestKernelDisclosurePack,
  AttestKernelDisclosureSelection, AttestKernelInput, AttestKernelMcpHandle, AttestKernelMcpOptions,
  AttestKernelMcpServeHandle, AttestKernelMcpServeOptions, AttestKernelReceiptOptions, AttestKernelReceiptBundle,
  AttestKernelReceiptsHandle, AttestKernelTelemetryOptions, AttestKernelWorkbenchHandle, AttestKernelWorkbenchOptions,
  ReceiptPersistOptions } from './kernel/bootstrap/attestKernel.ts';
