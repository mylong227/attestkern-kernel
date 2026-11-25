
/**
 * Windows 原生沙箱的可测注入缝。
 */
export interface WindowsNativeSandboxDeps {
  /** 平台覆盖（测试注入；缺省 `process.platform`）。 */
  readonly platform?: NodeJS.Platform | undefined;
  /** omni-cli 定位器（测试注入；缺省 {@link OmniCliLocator.locate}）。 */
  readonly locateCli?: (() => string) | undefined;
}
