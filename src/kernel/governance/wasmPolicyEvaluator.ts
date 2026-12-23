import type { SigstoreTlogEntry } from '../../contracts/ports/receipts/sigstoreTlogEntry.ts';
import type { AuthZenDecisionPort } from '../../contracts/ports/security/authzen/authZenDecisionPort.ts';
import type { AuthZenDecisionResponse } from '../../contracts/ports/security/authzen/authZenDecisionResponse.ts';
import type { AuthZenRequest } from '../../contracts/ports/security/authzen/authZenRequest.ts';
import type { WasmPolicyBundle } from '../../contracts/ports/security/authzen/wasmPolicyBundle.ts';
import type { WasmRunnerPort } from '../../contracts/ports/security/authzen/wasmRunnerPort.ts';
import { WasmPolicyEvaluator as PolicyAdapter } from '../adapters/policy/wasmPolicyEvaluator.ts';
import { SigstoreBundleVerifier } from '../receipts/evidence/sigstoreBundleVerifier.ts';

/** 治理入口将宿主的验签和透明日志端口绑定到同一份策略包。 */
export class WasmPolicyEvaluator implements AuthZenDecisionPort {
  private readonly adapter: PolicyAdapter;

  /**
   * @param bundle 宿主注入的签名策略包
   * @param verifySignature 验签端口（宿主实现；返回 true 才算签名有效）
   * @param verifyTlog 透明日志校验端口（可选；bundlePolicy.requireTlog 时必需）
   * @param runner 隔离执行端口（缺省内置 wasm 档）
   */
  public constructor(
    bundle: WasmPolicyBundle,
    verifySignature: (
      material: unknown,
      signingBytes: Uint8Array,
      signature: Uint8Array,
    ) => boolean,
    verifyTlog?: (entry: SigstoreTlogEntry, payloadHash: string) => boolean,
    runner?: WasmRunnerPort,
  ) {
    this.adapter = new PolicyAdapter(bundle, () => SigstoreBundleVerifier.verify(
      bundle.bundle, bundle.verifyPolicy, verifySignature, verifyTlog,
    ), runner);
  }

  public evaluate(request: AuthZenRequest): Promise<AuthZenDecisionResponse> {
    return this.adapter.evaluate(request);
  }
}
