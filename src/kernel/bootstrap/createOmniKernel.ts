/**
 * `createOmniKernel` 兼容入口（实现已按职责拆分为 `omniKernel*`）。
 *
 * 保留本文件作为**稳定导入路径**：`src/index.ts` / `src/embed.ts` 与既有深路径消费方
 * 继续从这里取 `OmniKernel` 与全部选项/句柄类型，拆分对调用点零改动。
 *
 * 拆分后的职责：
 *  - `omniKernel.ts`：句柄类（run/resume/fork/证书/导出/关闭）；
 *  - `omniKernelAssembler.ts`：一次性装配顺序（工作台 / MCP / 遥测 / 插件）；
 *  - `omniKernelReceipts.ts`：回执链、签名器、持久化与审计包句柄；
 *  - `omniKernelEventPorts.ts`：回执观察者 / 事件扇出；
 *  - `omniKernelSupport.ts`：无状态工具；
 *  - `omniKernelTypes.ts`：全部公开选项与句柄类型。
 */
export { OmniKernel } from './omniKernel.ts';
export type {
  OmniKernelAuditBundle,
  OmniKernelAatBundle,
  OmniKernelCapabilities,
  OmniKernelDisclosurePack,
  OmniKernelDisclosureSelection,
  OmniKernelInput,
  OmniKernelMcpHandle,
  OmniKernelMcpOptions,
  OmniKernelMcpServeHandle,
  OmniKernelMcpServeOptions,
  OmniKernelReceiptBundle,
  OmniKernelReceiptOptions,
  OmniKernelReceiptsHandle,
  OmniKernelTelemetryOptions,
  OmniKernelWorkbenchHandle,
  OmniKernelWorkbenchOptions,
  ReceiptPersistOptions,
} from './omniKernelTypes.ts';
