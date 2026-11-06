/**
 * 嵌入子路径（`@omniharness/kernel/embed`）—— **一次调用接入全部宿主侧能力**。
 *
 * 为什么单独成子路径：顶层公开面被 golden 锁在 60 符号（见 `src/index.ts`），而本入口
 * 是「组合根之上的组合根」：它把工作台、MCP 客户端、回执签发这些**可选且重**的能力
 * 一次装配好，不挤占稳定顶层。能力语义与默认值见
 * `src/kernel/bootstrap/createOmniKernel.ts` 的模块头。
 *
 * ```ts
 * import { createOmniKernel } from '@omniharness/kernel/embed';
 *
 * const kernel = await createOmniKernel({ workspaceRoot: process.cwd(), model });
 * const result = await kernel.runTask('把端口改成 8787');
 * console.log(result.finalText, kernel.capabilities());
 * await kernel.close();
 * ```
 */
export { OmniKernel, createOmniKernel } from './kernel/bootstrap/createOmniKernel.ts';
export type {
  OmniKernelCapabilities,
  OmniKernelInput,
  OmniKernelMcpHandle,
  OmniKernelMcpOptions,
  OmniKernelReceiptOptions,
  OmniKernelReceiptsHandle,
  OmniKernelWorkbenchHandle,
  OmniKernelWorkbenchOptions,
} from './kernel/bootstrap/createOmniKernel.ts';
