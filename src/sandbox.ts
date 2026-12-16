/**
 * 沙箱子路径（`@attestkern/kernel/sandbox`，M6.3 通电——盘点 §7.1）。
 *
 * 为什么提升：OS 级隔离实现（内核写隔离 / Landlock / 容器 / unshare 等）此前
 * **不可达**（公开面只有 passthrough/policy），嵌入者拿不到；盘点判它们「能用、
 * 但不可发现、不可承诺、不可测试」。本子路径使它们可被直接构造与探测。
 *
 * 承诺边界（如实，不越声称）：
 *  - `WindowsNativeSandbox`：写隔离由内核在 OS 层强制（工作区可写、越界写被拒），
 *    不依赖 shell 包装；需要 attestkern-cli 内核二进制。
 *  - `LinuxLandlockSandbox`：进程级内核强制；probe() 四条件全过才可用。
 *  - `LinuxBwrapSandbox` / `LinuxUnshareSandbox` / `ContainerSandbox` 等命令包装类：
 *    裁决可用，且 **`shell` / `shell_interactive` 两条执行路径都经 `wrapCommand` 接线**
 *    （2026-11-08 起交互式支路不再裸跑）；但「本机能否真跑」由各后端 `probe()` 与
 *    能力表（`SandboxCapabilityTable`）逐条如实描述——后端不可用时 fail-closed，
 *    绝不静默回退到策略档。
 *  - `PolicySandbox`：危险命令黑名单 + 工作区白名单——**策略层，不是隔离**。
 *  - `IsolationLadder`（M9 接线）：资产执行的四档信任-隔离阶梯（in-process / vm /
 *    os-sandbox / wasm），实现 `IsolationPort`；`os-sandbox` 与 `wasm` 档需宿主注入
 *    执行器，未注入即 `level-unavailable`（绝不假装有该档）。
 */
export { SandboxCapabilityTable } from './kernel/adapters/sandbox/sandboxCapabilityTable.ts';
// 网络隔离后端端口（B+ 方案 P2 预留）：宿主注入带证据 canary，内核 fail-closed 解析升级。
export { NetworkIsolationBackendResolver } from './kernel/adapters/sandbox/networkIsolationBackendResolver.ts';
export type { NetworkIsolationBackendPort } from './contracts/ports/runtime/sandbox/networkIsolationBackendPort.ts';
export type { NetworkIsolationProbe } from './contracts/ports/runtime/sandbox/networkIsolationProbe.ts';
export type { NetworkIsolationBackendVerdict } from './contracts/ports/runtime/sandbox/networkIsolationBackendVerdict.ts';
export { WindowsNativeSandbox } from './kernel/adapters/sandbox/windowsNativeSandbox.ts';
export type { WindowsNativeSandboxDeps } from './kernel/adapters/sandbox/windowsNativeSandbox.ts';
export { LinuxLandlockSandbox } from './kernel/adapters/sandbox/linuxLandlockSandbox.ts';
export { LinuxBwrapSandbox } from './kernel/adapters/sandbox/linuxBwrapSandbox.ts';
export { LinuxUnshareSandbox } from './kernel/adapters/sandbox/linuxUnshareSandbox.ts';
export { WslBwrapSandbox } from './kernel/adapters/sandbox/wslBwrapSandbox.ts';
export { ContainerSandbox } from './kernel/adapters/sandbox/containerSandbox.ts';
export { RestrictedSandbox } from './kernel/adapters/sandbox/restrictedSandbox.ts';
export { SandboxManager } from './kernel/adapters/sandbox/sandboxManager.ts';
export { NetworkEgressGuard } from './kernel/adapters/sandbox/networkEgressGuard.ts';
export { EgressProxy } from './kernel/adapters/sandbox/egressProxy.ts';
export { EgressProxyLauncher } from './kernel/adapters/sandbox/egressProxyLauncher.ts';
export { MacOsSeatbeltSandbox } from './kernel/adapters/sandbox/macosSeatbeltSandbox.ts';
export { IsolationLadder } from './kernel/adapters/isolation/isolationLadder.ts';
export { IsolationLadderFactory } from './kernel/adapters/isolation/isolationLadderFactory.ts';
export type { CapabilityRecord } from './contracts/ports/capability.ts';
export type {
  IsolationLadderOptions,
  OsSandboxRunner,
  WasmRunner,
} from './kernel/adapters/isolation/isolationLadder.ts';
export {
  BuiltinWasmRunner,
  DEFAULT_MAX_MODULE_BYTES,
} from './kernel/adapters/isolation/builtinWasmRunner.ts';
export type { BuiltinWasmRunnerOptions } from './kernel/adapters/isolation/builtinWasmRunner.ts';
