/**
 * 嵌入子路径（`@omniharness/kernel/embed`）—— **一次接入的类型面**。
 *
 * `OmniKernel.create()` 本身在顶层（`@omniharness/kernel`，第 60 个公开符号）；本子路径导出
 * 同一实现的完整选项/句柄类型与 `OmniKernel` 类，供宿主在 TypeScript 里显式标注。
 *
 * ```ts
 * import { OmniKernel } from '@omniharness/kernel';
 * import type { OmniKernelInput } from '@omniharness/kernel/embed';
 *
 * const input: OmniKernelInput = { workspaceRoot: process.cwd(), model };
 * const kernel = await OmniKernel.create(input);
 * const result = await kernel.runTask('把端口改成 8787');
 * await kernel.close();
 * ```
 */
export { OmniKernel } from './kernel/bootstrap/omniKernel.ts';
export { AdapterCombinationGuard } from './kernel/security/adapterCombinationGuard.ts';
export type {
  OmniKernelCapabilities,
  OmniKernelAuditBundle,
  OmniKernelDisclosurePack,
  OmniKernelDisclosureSelection,
  OmniKernelInput,
  OmniKernelMcpHandle,
  OmniKernelMcpOptions,
  OmniKernelMcpServeHandle,
  OmniKernelMcpServeOptions,
  OmniKernelReceiptOptions,
  OmniKernelReceiptBundle,
  OmniKernelReceiptsHandle,
  OmniKernelTelemetryOptions,
  OmniKernelWorkbenchHandle,
  OmniKernelWorkbenchOptions,
  ReceiptPersistOptions,
} from './kernel/bootstrap/omniKernel.ts';
