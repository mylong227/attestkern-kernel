import { createHash, randomUUID } from 'node:crypto';
import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { DelegationProblem } from '../../contracts/ports/runtime/delegation/delegationProblem.ts';
import type { DelegationRevocationPort } from '../../contracts/ports/runtime/delegation/delegationRevocationPort.ts';
import type { DelegationToken } from '../../contracts/ports/runtime/delegation/delegationToken.ts';
import type { DelegationTrustStore } from '../../contracts/ports/runtime/delegation/delegationTrustStore.ts';
import type { DelegationVerdict } from '../../contracts/ports/runtime/delegation/delegationVerdict.ts';
import type { DelegationVerifierPort } from '../../contracts/ports/runtime/delegation/delegationVerifierPort.ts';
import { Jcs } from '../../foundation/jcs.ts';
import type { IssueRootDelegationInput } from "./delegationChain/issueRootDelegationInput.ts";
export type { AttenuateDelegationInput } from "./delegationChain/attenuateDelegationInput.ts";
export type { IssueRootDelegationInput } from "./delegationChain/issueRootDelegationInput.ts";

import type { AttenuateDelegationInput } from "./delegationChain/attenuateDelegationInput.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 可衰减委托链（纯逻辑，无 IO）。
 *
 * 签发：`issueRoot` → `attenuate`（父签验签 → 子 scope ⊆ 父 → 子过期 ≤ 父 → 深度+1）。
 * 复核：`verify`（单令牌）或 `verifyChain`（逐跳 parentHash / principal / scope / expiry）。
 * 任何越权/篡改返回问题码，不抛裸异常。
 */
export class DelegationChain {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 签发根令牌。
   * @param input 主体/agent/scope/深度/有效期/签名者。
   * @returns 根令牌。
   */
  public static issueRoot(input: IssueRootDelegationInput): DelegationToken {
    const now = input.now ?? new Date();
    const ttl = input.ttlSeconds ?? 300;
    const token = {
      v: 1 as const,
      tokenId: `del:${randomUUID()}`,
      issuerId: input.signer.runtimeId(),
      principal: input.principal,
      agentId: input.agentId,
      parentTokenHash: null,
      depth: 0,
      maxDepth: input.maxDepth ?? 3,
      authority: {
        scopes: [...input.scopes],
        ...(input.maxCalls !== undefined ? { maxCalls: input.maxCalls } : {}),
      },
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
    };
    return DelegationChain.seal(token, input.signer);
  }

  /**
   * 从父令牌衰减出子令牌。
   * @param parent 父令牌。
   * @param input 子 agent/scope/有效期/签名者。
   * @returns 子令牌。
   * @throws Error 父令牌验签失败/越权（调用方应先 `verify` 获得问题码；本方法 fail-closed 抛错）。
   */
  public static attenuate(
    parent: DelegationToken,
    input: AttenuateDelegationInput,
  ): DelegationToken {
    const parentVerdict =
      input.parentSigner !== undefined
        ? DelegationChain.verify(parent, input.parentSigner, { now: input.now })
        : input.parentTrust !== undefined
          ? DelegationChain.verifyWithTrust(parent, input.parentTrust, {
              now: input.now,
              ...(input.revocations !== undefined ? { revocations: input.revocations } : {}),
            })
          : undefined;
    if (parentVerdict === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'DELEGATION_PARENT_TRUST_MISSING');
    }
    if (!parentVerdict.ok) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `DELEGATION_PARENT_INVALID: ${parentVerdict.problems.map((problem) => problem.code).join(',')}`,
      );
    }
    if (!DelegationChain.subsetOf(input.scopes, parent.authority.scopes)) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, 'DELEGATION_SCOPE_ESCALATION');
    }
    if (parent.depth + 1 > parent.maxDepth) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, 'DELEGATION_DEPTH_EXCEEDED');
    }
    const now = input.now ?? new Date();
    const ttl = input.ttlSeconds ?? 300;
    const expiresAt = new Date(now.getTime() + ttl * 1000);
    const parentExpiry = DelegationChain.parsedTimeOf(parent.expiresAt);
    // 父有效期不可解析 ⇒ 无法证明「子 ≤ 父」，按越权拒绝（不把 NaN 比较当通过）。
    if (parentExpiry === undefined || expiresAt.getTime() > parentExpiry) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, 'DELEGATION_EXPIRY_ESCALATION');
    }
    const maxCalls = input.maxCalls;
    if (
      maxCalls !== undefined &&
      parent.authority.maxCalls !== undefined &&
      maxCalls > parent.authority.maxCalls
    ) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, 'DELEGATION_CALL_BUDGET_ESCALATION');
    }
    const token = {
      v: 1 as const,
      tokenId: `del:${randomUUID()}`,
      issuerId: input.childSigner.runtimeId(),
      principal: parent.principal,
      agentId: input.agentId,
      parentTokenHash: DelegationChain.hashOf(parent),
      depth: parent.depth + 1,
      maxDepth: parent.maxDepth,
      authority: {
        scopes: [...input.scopes],
        ...(maxCalls !== undefined
          ? { maxCalls }
          : parent.authority.maxCalls !== undefined
            ? { maxCalls: parent.authority.maxCalls }
            : {}),
      },
      issuedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    return DelegationChain.seal(token, input.childSigner);
  }

  /**
   * 单令牌复核（签名/字段/有效期/深度）。
   * @param token 令牌。
   * @param signer 签发者身份。
   * @param options `now` 注入。
   * @returns 结论。
   */
  public static verify(
    token: DelegationToken,
    signer: AgentIdentityPort,
    options: { readonly now?: Date | undefined } = {},
  ): DelegationVerdict {
    const problems = DelegationChain.structuralProblems(token, options);
    if (!DelegationChain.verifySignature(token, signer)) {
      problems.push({ code: 'SIGNATURE_INVALID', detail: token.tokenId });
    }
    return { ok: problems.length === 0, problems };
  }

  /**
   * 单令牌跨 issuer 复核（信任根按 kid 解析 + 吊销表）。
   * @param token 令牌。
   * @param trust 信任根。
   * @param options 时钟 / 吊销表。
   * @returns 结论。
   */
  public static verifyWithTrust(
    token: DelegationToken,
    trust: DelegationTrustStore,
    options: {
      readonly now?: Date | undefined;
      readonly revocations?: DelegationRevocationPort | undefined;
    } = {},
  ): DelegationVerdict {
    const problems = DelegationChain.structuralProblems(token, options);
    const maybeRevocations = trust as unknown as Partial<DelegationRevocationPort>;
    const revocations =
      options.revocations ??
      (typeof maybeRevocations.isRevoked === 'function'
        ? (maybeRevocations as DelegationRevocationPort)
        : undefined);
    if (revocations?.isRevoked(token.tokenId) === true) {
      problems.push({ code: 'REVOKED', detail: token.tokenId });
    }
    const verifier = trust.verifierFor(token.signature.kid);
    if (verifier === undefined) {
      problems.push({ code: 'UNTRUSTED_ISSUER', detail: token.signature.kid });
    } else if (!DelegationChain.verifySignature(token, verifier)) {
      problems.push({ code: 'SIGNATURE_INVALID', detail: token.tokenId });
    }
    return { ok: problems.length === 0, problems };
  }

  /**
   * 形状 + 语义的结构复核（签名以外的一切）。
   *
   * 分两层（fail-closed）：先判字段存在，再判**语义**——日期可解析、`iat <= exp`、
   * 深度为整数、issuer 与签名 kid 同一主体。语义层必须在这里拦，不能让非法值走到
   * 「比较恒为 false」的放行分支。
   * @param token 令牌。
   * @param options 时钟注入。
   * @returns 问题码列表（空 = 结构/语义合法）。
   */
  private static structuralProblems(
    token: DelegationToken,
    options: { readonly now?: Date | undefined },
  ): DelegationProblem[] {
    const problems: DelegationProblem[] = [];
    for (const [field, value] of [
      ['tokenId', token.tokenId],
      ['issuerId', token.issuerId],
      ['principal', token.principal],
      ['agentId', token.agentId],
      ['issuedAt', token.issuedAt],
      ['expiresAt', token.expiresAt],
    ] as const) {
      if (typeof value !== 'string' || value.length === 0) {
        problems.push({ code: 'MISSING_FIELD', detail: field });
      }
    }
    // R4/p06-2：`issuerId` 必须是签名者本人。跨 issuer 复核按 `signature.kid` 取信任根，
    // 两者不一致时任一受信 issuer 都能签出「issuerId: <另一 agent>」的令牌并通过复核，
    // AAT 的 parentAgentId 就成了签发方任意填写、无法证伪的字段。
    if (token.issuerId !== token.signature.kid) {
      problems.push({
        code: 'ISSUER_MISMATCH',
        detail: `issuerId=${token.issuerId} signature.kid=${token.signature.kid}`,
      });
    }
    if (!Number.isInteger(token.depth) || !Number.isInteger(token.maxDepth)) {
      problems.push({ code: 'MALFORMED_FIELD', detail: 'depth/maxDepth must be integers' });
    } else if (token.depth < 0 || token.depth > token.maxDepth) {
      problems.push({ code: 'DEPTH_EXCEEDED', detail: String(token.depth) });
    }
    // R4/p06-3：日期必须先做语义复核。旧实现直接比较 `Date.parse` 的 NaN——`now < NaN` 与
    // `now >= NaN` 都是 false，即「畸形日期 = 永久委派」（NOT_YET_VALID/EXPIRED 永不触发），
    // 与 `structuralProblems` 自称的 fail-closed 相反。
    const issuedAt = DelegationChain.parsedTimeOf(token.issuedAt);
    const expiresAt = DelegationChain.parsedTimeOf(token.expiresAt);
    if (issuedAt === undefined) {
      problems.push({ code: 'MALFORMED_FIELD', detail: `issuedAt=${token.issuedAt}` });
    }
    if (expiresAt === undefined) {
      problems.push({ code: 'MALFORMED_FIELD', detail: `expiresAt=${token.expiresAt}` });
    }
    if (issuedAt !== undefined && expiresAt !== undefined && issuedAt > expiresAt) {
      problems.push({ code: 'MALFORMED_FIELD', detail: 'issuedAt is after expiresAt' });
    }
    const now = (options.now ?? new Date()).getTime();
    if (issuedAt !== undefined && now < issuedAt) {
      problems.push({ code: 'NOT_YET_VALID', detail: token.issuedAt });
    }
    if (expiresAt !== undefined && now >= expiresAt) {
      problems.push({ code: 'EXPIRED', detail: token.expiresAt });
    }
    return problems;
  }

  /**
   * 解析令牌时间字段（ISO 8601 毫秒精度）。
   *
   * 单源：`structuralProblems` / `attenuate` / `chainLinkProblems` 都经它判定，
   * 不再各自 `Date.parse` 后直接比较（NaN 参与比较恒为 false 是本类此前最危险的形态）。
   * @param value 字段原文。
   * @returns Unix 毫秒；不可解析时为 undefined（调用方按 `MALFORMED_FIELD` fail-closed）。
   */
  private static parsedTimeOf(value: string): number | undefined {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  /**
   * 整链复核（逐跳 parentHash / principal / scope / expiry / depth）。
   * @param tokens 根 → 叶。
   * @param signers 与 tokens 对齐的签发者身份。
   * @param options `now` 注入。
   * @returns 结论。
   */
  public static verifyChain(
    tokens: readonly DelegationToken[],
    signers: readonly AgentIdentityPort[],
    options: { readonly now?: Date | undefined } = {},
  ): DelegationVerdict {
    const problems: DelegationProblem[] = [];
    if (tokens.length === 0) {
      return { ok: false, problems: [{ code: 'MISSING_FIELD', detail: 'empty chain' }] };
    }
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      const signer = signers[index];
      if (token === undefined || signer === undefined) {
        problems.push({ code: 'MISSING_FIELD', detail: `chain[${String(index)}]` });
        continue;
      }
      problems.push(...DelegationChain.verify(token, signer, options).problems);
    }
    problems.push(...DelegationChain.chainLinkProblems(tokens));
    return { ok: problems.length === 0, problems };
  }

  /**
   * 整链跨 issuer 复核（信任根 + 吊销表）。
   * @param tokens 根 → 叶。
   * @param trust 信任根。
   * @param options 时钟 / 吊销表。
   * @returns 结论。
   */
  public static verifyChainWithTrust(
    tokens: readonly DelegationToken[],
    trust: DelegationTrustStore,
    options: {
      readonly now?: Date | undefined;
      readonly revocations?: DelegationRevocationPort | undefined;
    } = {},
  ): DelegationVerdict {
    const problems: DelegationProblem[] = [];
    if (tokens.length === 0) {
      return { ok: false, problems: [{ code: 'MISSING_FIELD', detail: 'empty chain' }] };
    }
    for (const token of tokens) {
      problems.push(...DelegationChain.verifyWithTrust(token, trust, options).problems);
    }
    problems.push(...DelegationChain.chainLinkProblems(tokens));
    return { ok: problems.length === 0, problems };
  }

  private static chainLinkProblems(tokens: readonly DelegationToken[]): DelegationProblem[] {
    const problems: DelegationProblem[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token === undefined) continue;
      if (index === 0) {
        if (token.parentTokenHash !== null || token.depth !== 0) {
          problems.push({ code: 'PARENT_HASH_MISMATCH', detail: 'root must have null parent/depth 0' });
        }
        continue;
      }
      const parent = tokens[index - 1];
      if (parent === undefined) continue;
      const parentHash = DelegationChain.hashOfOrUndefined(parent);
      if (parentHash === undefined) {
        // 前驱不可序列化 ⇒ 无从证明 parentTokenHash 关系（fail-closed，不抛 JcsError）。
        problems.push({ code: 'MALFORMED_FIELD', detail: token.tokenId });
      } else if (token.parentTokenHash !== parentHash) {
        problems.push({ code: 'PARENT_HASH_MISMATCH', detail: token.tokenId });
      }
      if (token.principal !== parent.principal) {
        problems.push({ code: 'PRINCIPAL_MISMATCH', detail: token.tokenId });
      }
      if (!DelegationChain.subsetOf(token.authority.scopes, parent.authority.scopes)) {
        problems.push({ code: 'SCOPE_ESCALATION', detail: token.tokenId });
      }
      const childExpiry = DelegationChain.parsedTimeOf(token.expiresAt);
      const parentExpiry = DelegationChain.parsedTimeOf(parent.expiresAt);
      if (childExpiry === undefined || parentExpiry === undefined) {
        // 不可解析即无从证明「子 ≤ 父」——按畸形拒绝（NaN 比较恒 false 会静默放行）。
        problems.push({ code: 'MALFORMED_FIELD', detail: token.tokenId });
      } else if (childExpiry > parentExpiry) {
        problems.push({ code: 'EXPIRY_ESCALATION', detail: token.tokenId });
      }
      if (token.depth !== parent.depth + 1) {
        problems.push({ code: 'DEPTH_EXCEEDED', detail: token.tokenId });
      }
      if (
        token.authority.maxCalls !== undefined &&
        parent.authority.maxCalls !== undefined &&
        token.authority.maxCalls > parent.authority.maxCalls
      ) {
        problems.push({ code: 'CALL_BUDGET_ESCALATION', detail: token.tokenId });
      }
    }
    return problems;
  }

  /**
   * 令牌内容哈希（剔除签名）。
   * @param token 令牌。
   * @returns SHA-256(JCS(unsigned))。
   */
  public static hashOf(token: DelegationToken): string {
    return createHash('sha256')
      .update(Jcs.serialize(DelegationChain.unsigned(token)), 'utf8')
      .digest('hex');
  }

  /**
   * 子 scope 是否被父 scope 覆盖。
   * @param child 子 scopes。
   * @param parent 父 scopes。
   * @returns 全覆盖时为 true。
   */
  public static subsetOf(
    child: readonly string[],
    parent: readonly string[],
  ): boolean {
    return child.every((scope) => parent.some((candidate) => DelegationChain.covers(candidate, scope)));
  }

  private static covers(parent: string, child: string): boolean {
    if (parent === '*' || parent === child) return true;
    if (parent.endsWith('*')) return child.startsWith(parent.slice(0, -1));
    return false;
  }

  private static unsigned(token: DelegationToken): Omit<DelegationToken, 'signature'> {
    const { signature: _signature, ...unsigned } = token;
    return unsigned;
  }

  private static seal(
    unsigned: Omit<DelegationToken, 'signature'>,
    signer: AgentIdentityPort,
  ): DelegationToken {
    return {
      ...unsigned,
      signature: {
        alg: 'Ed25519',
        kid: signer.runtimeId(),
        sig: signer.sign(Jcs.serialize(unsigned)),
      },
    };
  }

  private static verifySignature(token: DelegationToken, signer: DelegationVerifierPort): boolean {
    if (token.signature.kid !== signer.runtimeId()) return false;
    try {
      return signer.verify(Jcs.serialize(DelegationChain.unsigned(token)), token.signature.sig);
    } catch {
      // 令牌里存在不可 JCS 序列化的值（NaN/Infinity/循环引用）：无法重算待验负载 ⇒
      // fail-closed 判无效。`verify` 的契约是返回问题码，不把序列化异常抛给调用方。
      return false;
    }
  }

  /**
   * 令牌内容哈希（失败回退 `undefined`）。
   *
   * 整链复核用：前驱令牌不可序列化时无法证明 `parentTokenHash` 关系，调用方按
   * `MALFORMED_FIELD` fail-closed（而不是让 `JcsError` 从复核里抛出去）。
   * @param token 令牌。
   * @returns SHA-256(JCS(unsigned))；不可序列化时 undefined。
   */
  private static hashOfOrUndefined(token: DelegationToken): string | undefined {
    try {
      return DelegationChain.hashOf(token);
    } catch {
      return undefined;
    }
  }
}
