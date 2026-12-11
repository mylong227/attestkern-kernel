import { createHash, randomUUID } from 'node:crypto';
import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { DelegationProblem } from '../../contracts/ports/runtime/delegation/delegationProblem.ts';
import type { DelegationRevocationPort } from '../../contracts/ports/runtime/delegation/delegationRevocationPort.ts';
import type { DelegationToken } from '../../contracts/ports/runtime/delegation/delegationToken.ts';
import type { DelegationTrustStore } from '../../contracts/ports/runtime/delegation/delegationTrustStore.ts';
import type { DelegationVerdict } from '../../contracts/ports/runtime/delegation/delegationVerdict.ts';
import type { DelegationVerifierPort } from '../../contracts/ports/runtime/delegation/delegationVerifierPort.ts';
import { Jcs } from '../receipts/jcs.ts';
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
    if (expiresAt.getTime() > Date.parse(parent.expiresAt)) {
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
    if (token.depth < 0 || token.depth > token.maxDepth) {
      problems.push({ code: 'DEPTH_EXCEEDED', detail: String(token.depth) });
    }
    const now = (options.now ?? new Date()).getTime();
    if (now < Date.parse(token.issuedAt)) {
      problems.push({ code: 'NOT_YET_VALID', detail: token.issuedAt });
    }
    if (now >= Date.parse(token.expiresAt)) {
      problems.push({ code: 'EXPIRED', detail: token.expiresAt });
    }
    return problems;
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
      if (token.parentTokenHash !== DelegationChain.hashOf(parent)) {
        problems.push({ code: 'PARENT_HASH_MISMATCH', detail: token.tokenId });
      }
      if (token.principal !== parent.principal) {
        problems.push({ code: 'PRINCIPAL_MISMATCH', detail: token.tokenId });
      }
      if (!DelegationChain.subsetOf(token.authority.scopes, parent.authority.scopes)) {
        problems.push({ code: 'SCOPE_ESCALATION', detail: token.tokenId });
      }
      if (Date.parse(token.expiresAt) > Date.parse(parent.expiresAt)) {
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
    return signer.verify(Jcs.serialize(DelegationChain.unsigned(token)), token.signature.sig);
  }
}
