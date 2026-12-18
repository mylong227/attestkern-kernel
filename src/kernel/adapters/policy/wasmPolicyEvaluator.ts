import { createHash } from 'node:crypto';
import type { SigstoreTlogEntry } from '../../../contracts/ports/receipts/sigstoreTlogEntry.ts';
import type { AuthZenDecisionPort } from '../../../contracts/ports/security/authzen/authZenDecisionPort.ts';
import type { AuthZenDecisionResponse } from '../../../contracts/ports/security/authzen/authZenDecisionResponse.ts';
import type { AuthZenRequest } from '../../../contracts/ports/security/authzen/authZenRequest.ts';
import type { WasmPolicyBundle } from '../../../contracts/ports/security/authzen/wasmPolicyBundle.ts';
import type { CapabilityRecord } from '../../../contracts/ports/capability/capabilityRecord.ts';
import type { WasmRunnerPort } from '../../../contracts/ports/security/authzen/wasmRunnerPort.ts';
import { SigstoreBundleVerifier } from '../../receipts/evidence/sigstoreBundleVerifier.ts';
import { BuiltinWasmRunner } from '../isolation/builtinWasmRunner.ts';
import { AuthZenRequestGuard } from './authZenRequestGuard.ts';
import { Shape } from '../../util/shapeGuard/shape.ts';

/** 缺省 fuel（>0；执行器只把它当"已声明预算"的开关，真实中止靠时间预算）。 */
const DEFAULT_FUEL = 1_000_000;
/** 缺省决策入口导出名。 */
const DEFAULT_ENTRY = 'decide';
/** 决策码 → 决定（无 input 模式：入口返回字符串）。仅三个白名单值，其余 fail-closed。 */
const DECISION_CODES: Readonly<Record<string, AuthZenDecisionResponse['decision']>> = {
  'permit': 'permit',
  'deny': 'deny',
  'ask': 'ask',
};
/** 执行器不读 asset（只读 payload），用最小占位（与 builtinWasmRunner 测试同口径）。 */
const ASSET = { asset: {}, schemaKind: 'wasm-policy' } as unknown as CapabilityRecord;

/**
 * P1-E Wasm 策略执行器（实现 {@link AuthZenDecisionPort}，可作为 floor 的外部 PDP 注入）。
 *
 * 四道 fail-closed 门禁，任一不过即返回 `decision='deny', status='error'`：
 * 1. 包形状（模块字节非空 / 摘要 64 hex / 版本非空 / fuel 正 / entry 非空）；
 * 2. **字节钉住**：moduleBytes 的 SHA-256 必须等于 pinnedSha256，且 DSSE payload 解码后
 *    逐字节等于 moduleBytes —— 防"签名的是 A、执行的是 B"与旧签名 bundle 重放；
 * 3. bundle 验签：{@link SigstoreBundleVerifier} 校验签名 / 信任根 / identity+issuer 绑定 / tlog；
 * 4. 隔离执行 + 决策白名单：{@link BuiltinWasmRunner} 带 fuel 执行，入口返回值只能是
 *    permit/deny/ask，非法值（含 trap / 越界 / 超时）一律拒绝。
 *
 * 验签密钥与 tlog 校验器由宿主注入（在 agent 边界之外），执行器默认用内置 wasm 档。
 */
export class WasmPolicyEvaluator implements AuthZenDecisionPort {
  private static readonly PACKAGE_SHAPE = Shape.objectOf({
    bundle: Shape.isObject,
    moduleBytes: Shape.isObject,
    pinnedSha256: Shape.matching(/^[a-f0-9]{64}$/u),
    verifyPolicy: Shape.isObject,
    policyVersion: Shape.matching(/\S/u),
    entry: Shape.optional(Shape.matching(/\S/u)),
    fuel: Shape.optional(Shape.isNonNegativeInt),
  });

  private readonly bundle: WasmPolicyBundle;
  private readonly verifySignature: (
    material: unknown,
    signingBytes: Uint8Array,
    signature: Uint8Array,
  ) => boolean;
  private readonly verifyTlog: ((entry: SigstoreTlogEntry, payloadHash: string) => boolean) | undefined;
  private readonly runner: WasmRunnerPort;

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
    runner: WasmRunnerPort = new BuiltinWasmRunner(),
  ) {
    this.bundle = bundle;
    this.verifySignature = verifySignature;
    this.verifyTlog = verifyTlog;
    this.runner = runner;
  }

  /** 对授权请求给出决策；任一门禁不过即 fail-closed（deny/error）。 */
  public async evaluate(request: AuthZenRequest): Promise<AuthZenDecisionResponse> {
    const problems = AuthZenRequestGuard.inspect(request);
    if (problems.length > 0) {
      return WasmPolicyEvaluator.reject('WASM_REQUEST_INVALID', `四元组不完整：${problems.join('；')}`);
    }
    if (!WasmPolicyEvaluator.packageValid(this.bundle)) {
      return WasmPolicyEvaluator.reject('WASM_POLICY_INVALID', '策略包形状非法');
    }
    if (!WasmPolicyEvaluator.bytesPinned(this.bundle)) {
      return WasmPolicyEvaluator.reject('WASM_POLICY_TAMPERED', '模块字节与钉住摘要/DSSE payload 不符');
    }
    const verdict = SigstoreBundleVerifier.verify(
      this.bundle.bundle,
      this.bundle.verifyPolicy,
      this.verifySignature,
      this.verifyTlog,
    );
    if (!verdict.valid) {
      return WasmPolicyEvaluator.reject('WASM_BUNDLE_UNVERIFIED', `bundle 验签失败：${verdict.reasons.join('；')}`);
    }
    const result = await this.runner.run<string>({
      asset: ASSET,
      payload: {
        kind: 'wasm-module',
        bytes: this.bundle.moduleBytes,
        entry: this.bundle.entry ?? DEFAULT_ENTRY,
        fuel: this.bundle.fuel ?? DEFAULT_FUEL,
      },
    });
    if (!result.ok) {
      return WasmPolicyEvaluator.reject('WASM_EXEC_DENIED', `策略模块执行被拒：${result.denied.reason}`);
    }
    const decision = DECISION_CODES[String(result.value).trim().toLowerCase()];
    if (decision === undefined) {
      return WasmPolicyEvaluator.reject('WASM_DECISION_INVALID', `策略模块返回非法决策码：${String(result.value)}`);
    }
    return {
      decision,
      status: 'matched',
      reasons: [`wasm 策略包已验签钉住并执行：policyVersion=${this.bundle.policyVersion}`],
      policyVersion: this.bundle.policyVersion,
      policyHash: this.bundle.pinnedSha256,
    };
  }

  /** 包形状守卫：形状 + Uint8Array 非空 + fuel > 0（无预算不执行）。 */
  private static packageValid(bundle: WasmPolicyBundle): boolean {
    if (bundle === null || typeof bundle !== 'object' || !WasmPolicyEvaluator.PACKAGE_SHAPE(bundle)) return false;
    if (!(bundle.moduleBytes instanceof Uint8Array) || bundle.moduleBytes.length === 0) return false;
    const fuel = bundle.fuel ?? DEFAULT_FUEL;
    return fuel > 0;
  }

  /** 字节钉住：SHA-256(moduleBytes)==pinnedSha256 且 DSSE payload 解码逐字节相等。 */
  private static bytesPinned(bundle: WasmPolicyBundle): boolean {
    const digest = createHash('sha256').update(bundle.moduleBytes).digest('hex');
    if (digest !== bundle.pinnedSha256) return false;
    const payload = (bundle.bundle as { dsseEnvelope?: { payload?: unknown } }).dsseEnvelope?.payload;
    if (typeof payload !== 'string' || !/^[A-Za-z0-9+/=]+$/u.test(payload)) return false;
    const decoded = Buffer.from(payload, 'base64');
    return decoded.length === bundle.moduleBytes.length && decoded.equals(Buffer.from(bundle.moduleBytes));
  }

  /** 统一的 fail-closed 响应（policyHash 用零摘要表示未生效）。 */
  private static reject(code: string, reason: string): AuthZenDecisionResponse {
    return {
      decision: 'deny',
      status: 'error',
      reasons: [`${code}: ${reason}`],
      policyVersion: 'unavailable',
      policyHash: '0'.repeat(64),
    };
  }
}
