import type { SandboxExitCleanup } from '../sandboxExitCleanup.ts';


/**
 * Windows 原生沙箱的可测注入缝。
 */
export interface WindowsNativeSandboxDeps {
  readonly exitCleanup?: SandboxExitCleanup;
  /** 平台覆盖（测试注入；缺省 `process.platform`）。 */
  readonly platform?: NodeJS.Platform | undefined;
  /** attestkern-cli 定位器（测试注入；缺省 {@link AttestCliLocator.locate}）。 */
  readonly locateCli?: (() => string) | undefined;
}
