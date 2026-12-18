import type { SigstoreBundleV03 } from '../../receipts/sigstoreBundleV03.ts';
import type { SigstoreBundlePolicy } from '../../receipts/sigstoreBundlePolicy.ts';

/**
 * 宿主注入的 Wasm 策略包（P1-E Wasm 内嵌形态）。
 *
 * 内核**不内置** OPA/Cedar 引擎，也不编译任何策略语言；本类型只描述"一个已由宿主编译、
 * 签名、钉住摘要的 wasm 决策模块 + 验它的材料"。内核侧的全部职责是可证伪地验证：
 * 1. bundle 的 DSSE 签名 / identity / issuer 绑定 / tlog（{@link SigstoreBundleV03}）；
 * 2. 模块字节的 SHA-256 == {@link pinnedSha256}（防旧签名 bundle 重放）；
 * 3. 在 fuel 预算内由隔离档执行（{@link BuiltinWasmRunner} 的强制终止）；
 * 4. 模块入口返回的决策码只能映射到 permit/deny/ask，非法值一律 fail-closed。
 *
 * 策略逻辑本身在 wasm 模块内，内核无从也无需审查——只保证"跑的是被签名钉住的那份、
 * 跑不动就拒、跑出看不懂的结果也拒"。
 */
export interface WasmPolicyBundle {
  /** Sigstore bundle v0.3：DSSE payload 必须正好是本包的 `moduleBytes`。 */
  readonly bundle: SigstoreBundleV03;
  /** wasm 模块字节（决策模块，由宿主编译）。 */
  readonly moduleBytes: Uint8Array;
  /** 钉住的模块 SHA-256（hex）；必须与 DSSE payload 摘要一致。 */
  readonly pinnedSha256: string;
  /** bundle 验签策略（信任根/身份/issuer/tlog 要求）。 */
  readonly verifyPolicy: SigstoreBundlePolicy;
  /** 决策入口导出名（缺省 `decide`）。 */
  readonly entry?: string;
  /** fuel 预算（>0；缺省由执行器给保守值）。 */
  readonly fuel?: number;
  /** 策略版本（写入决策响应以便审计解释差异）。 */
  readonly policyVersion: string;
}
