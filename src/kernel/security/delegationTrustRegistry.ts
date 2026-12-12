import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DelegationRevocationPort } from '../../contracts/ports/runtime/delegation/delegationRevocationPort.ts';
import type { DelegationTrustSnapshot } from '../../contracts/ports/runtime/delegation/delegationTrustSnapshot.ts';
import type { DelegationTrustStore } from '../../contracts/ports/runtime/delegation/delegationTrustStore.ts';
import type { DelegationVerifierPort } from '../../contracts/ports/runtime/delegation/delegationVerifierPort.ts';
import { AtomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import { Shape } from '../util/shapeGuard/shape.ts';
import { PublicKeyDelegationVerifier } from './publicKeyDelegationVerifier.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 内置委托信任根/吊销表（进程内，可增量注册 + JSON 快照持久化）。
 *
 * 内核不再要求宿主自己实现 `DelegationTrustStore` / `DelegationRevocationPort`：
 * 远端 issuer 的 verifier 注册进来即可跨 issuer 复核；`revoke(tokenId)` 后执行期即拒。
 * `save(path)` / `load(path)` 负责跨进程分发（文件格式即 `DelegationTrustSnapshot`）。
 */
export class DelegationTrustRegistry implements DelegationTrustStore, DelegationRevocationPort {
  private readonly verifiers = new Map<string, DelegationVerifierPort>();
  private readonly revoked = new Set<string>();

  /**
   * 注册/替换一个 issuer 的验签身份。
   * @param verifier 验签身份（`AgentIdentityPort` 结构性满足）。
   * @returns 无返回值。
   */
  public register(verifier: DelegationVerifierPort): void {
    this.verifiers.set(verifier.runtimeId(), verifier);
  }

  /**
   * 注销 issuer。
   * @param kid 签发者 id。
   * @returns 是否存在并删除。
   */
  public unregister(kid: string): boolean {
    return this.verifiers.delete(kid);
  }

  /**
   * 吊销令牌。
   * @param tokenId 令牌 id。
   * @returns 无返回值。
   */
  public revoke(tokenId: string): void {
    this.revoked.add(tokenId);
  }

  /**
   * 解除吊销（运维纠错用）。
   * @param tokenId 令牌 id。
   * @returns 是否存在并删除。
   */
  public unrevoke(tokenId: string): boolean {
    return this.revoked.delete(tokenId);
  }

  /**
   * 信任根解析。
   * @param kid 签发者 id。
   * @returns verifier；未注册为 undefined。
   */
  public verifierFor(kid: string): DelegationVerifierPort | undefined {
    return this.verifiers.get(kid);
  }

  /**
   * 吊销查询。
   * @param tokenId 令牌 id。
   * @returns 已吊销为 true。
   */
  public isRevoked(tokenId: string): boolean {
    return this.revoked.has(tokenId);
  }

  /** 已注册 issuer id（诊断/审计用）。 */
  public issuers(): readonly string[] {
    return [...this.verifiers.keys()];
  }

  /** 已吊销 token id（诊断/审计用）。 */
  public revokedTokens(): readonly string[] {
    return [...this.revoked];
  }

  /**
   * 导出快照（只含带公钥的 verifier；无私钥身份无法跨进程重建）。
   * @returns 可 JSON 序列化快照。
   */
  public toJSON(): DelegationTrustSnapshot {
    const issuers: { kid: string; publicKeySsh: string }[] = [];
    for (const [kid, verifier] of this.verifiers) {
      const publicKeySsh = verifier.publicKeySsh?.();
      if (publicKeySsh !== undefined) issuers.push({ kid, publicKeySsh });
    }
    return { issuers, revoked: this.revokedTokens() };
  }

  /**
   * 从快照重建（公钥 verifier）。
   * @param snapshot 快照。
   * @returns 新注册表。
   */
  public static fromJSON(snapshot: DelegationTrustSnapshot): DelegationTrustRegistry {
    const registry = new DelegationTrustRegistry();
    for (const issuer of snapshot.issuers) {
      registry.register(new PublicKeyDelegationVerifier(issuer.kid, issuer.publicKeySsh));
    }
    for (const tokenId of snapshot.revoked) registry.revoke(tokenId);
    return registry;
  }

  /**
   * 原子保存快照。
   * @param path 目标文件。
   * @returns 无返回值。
   */
  public save(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    AtomicFileWriter.writeSync(path, JSON.stringify(this.toJSON()));
  }

  /**
   * 从文件加载；文件不存在返回空注册表。
   *
   * 快照一旦存在就**必须整体合法**（2026-12-12 CR P1-2）：旧实现对 `revoked` / `issuers`
   * 里的非法条目逐条 `filter` 丢弃——形如 `{"revoked":[{"tokenId":"..."}]}` 的漂移快照会被
   * 读成「没有任何吊销」，已吊销令牌重新可用且调用方拿不到任何错误。吊销表是安全判定输入，
   * 静默变松比拒绝加载危险得多，故改为 fail-closed。
   * @param path 快照文件。
   * @returns 注册表。
   * @throws AttestError 文件存在但不是合法快照（`DELEGATION_TRUST_SNAPSHOT_INVALID`）。
   */
  public static load(path: string): DelegationTrustRegistry {
    if (!existsSync(path)) return new DelegationTrustRegistry();
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!Shape.isObject(parsed)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'DELEGATION_TRUST_SNAPSHOT_INVALID：快照顶层应为对象');
    }
    // 字段整体缺失按空表（旧快照兼容）；字段存在但形状不符即拒绝，绝不逐条裁剪。
    const normalized = {
      issuers: parsed['issuers'] ?? [],
      revoked: parsed['revoked'] ?? [],
    };
    if (!SNAPSHOT_SHAPE(normalized)) {
      throw new AttestError(
        ErrorCode.INVALID_ARGUMENT,
        'DELEGATION_TRUST_SNAPSHOT_INVALID：issuers 须为 {kid, publicKeySsh} 非空字符串数组，revoked 须为字符串数组',
      );
    }
    return DelegationTrustRegistry.fromJSON(normalized);
  }
}

/** 跨进程信任快照形状（吊销表与信任根都是安全判定输入，任一元素不合法即整份拒绝）。 */
const SNAPSHOT_SHAPE = Shape.objectOf({
  issuers: Shape.arrayOf(
    Shape.objectOf({
      kid: Shape.matching(/\S/u),
      publicKeySsh: Shape.matching(/\S/u),
    }),
  ),
  revoked: Shape.arrayOf(Shape.matching(/\S/u)),
});
