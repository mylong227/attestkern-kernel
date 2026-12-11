/**
 * 沙箱探测注入面（测试可用它构造确定性的「有/无 OS 隔离」两种机器）。
 *
 * 为什么需要注入：`probeDefaultSandbox` 直接读 `process.platform` 与真实内核探测，
 * 于是 `sandboxFailClosed` 契约测试只能在「探测不到隔离」的机器上跑到 fail-closed 负例，
 * 在 CI（能探测到隔离）反而静默跳过——而且判据的开关是被测逻辑自己的探测结果，
 * 探测实现谎报时用例只会跳过、不会变红（2026-12-11 CR P1-6）。
 *
 * 每个字段缺省都走真实探测；测试只覆盖它需要的那一项。
 */
export interface SandboxProbeInput {
  /** 平台覆盖（缺省 `process.platform`）。 */
  readonly platform?: NodeJS.Platform;
  /** Landlock 是否可用（缺省真实探测）。 */
  readonly landlockAvailable?: boolean;
  /** Windows 原生写隔离是否可用（缺省按 `SandboxCapabilityTable` 的真实探测）。 */
  readonly windowsNativeAvailable?: boolean;
  /** macOS seatbelt 是否可用（缺省真实探测）。 */
  readonly seatbeltAvailable?: boolean;
}
