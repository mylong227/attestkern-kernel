/**
 * 嵌入子路径（`@attestkern/kernel/embed`）—— **一次接入的类型面**。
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
export { AdapterCombinationGuard } from './kernel/security/adapterCombinationGuard.ts';
export type {
  AttestKernelCapabilities,
  AttestKernelAuditBundle,
  AttestKernelDisclosurePack,
  AttestKernelDisclosureSelection,
  AttestKernelInput,
  AttestKernelMcpHandle,
  AttestKernelMcpOptions,
  AttestKernelMcpServeHandle,
  AttestKernelMcpServeOptions,
  AttestKernelReceiptOptions,
  AttestKernelReceiptBundle,
  AttestKernelReceiptsHandle,
  AttestKernelTelemetryOptions,
  AttestKernelWorkbenchHandle,
  AttestKernelWorkbenchOptions,
  ReceiptPersistOptions,
} from './kernel/bootstrap/attestKernel.ts';
