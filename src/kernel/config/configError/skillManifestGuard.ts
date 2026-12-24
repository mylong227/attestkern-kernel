import { KernelEnv } from "../kernelEnv.ts";
import { ENV } from "../../../contracts/ports/config/envName.ts";
import { SkillManifestSigner } from "../../skill/install/registry.ts";
import { ConfigError } from "../../../contracts/errors/configError.ts";
import type { SkillSignatureState } from "./skillSignatureState.ts";

/**
 * 技能包签名闸（R4/p09-5）：把「验签」接进**加载路径**，而不是只留一个零调用点的库能力。
 *
 * 旧状态：`SkillManifestSigner` 在 `src` 内零调用点，`--skills` 把 `{version,signature,
 * publicKey,skills}` 当普通配置读入（`signature`/`publicKey` 静默丢弃），而唯一会验签的
 * API 在缺省参数下对自签包返回 `true`——「声称存在但不存在」的安全控制。
 *
 * 现在的口径（fail-closed）：
 *  1. 形状是签名包 ⇒ 必须用 `ATTESTKERN_SKILL_TRUSTED_KEY` 的可信公钥验签；**未配置可信公钥
 *     一律拒绝**（与类注释承诺一致），验签失败同样拒绝；
 *  2. 只带 `signature`/`publicKey` 之一（畸形签名包）⇒ 拒绝，不降级成「普通技能配置」；
 *  3. 普通技能清单（未签名）⇒ 原样放行，但结果状态是 `'unverified'`（如实标注，不静默当已验证）。
 */
export class SkillManifestGuard {
  // 纯静态类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 若入参是签名包则验签，返回「可继续归一化的技能清单」与验签状态。
   * @param raw 原始 JSON（数组 / `{skills:[...]}` / 签名包）。
   * @param source 来源标识（报错点名，如 `--skills <path>` / `attestkern.json`）。
   * @returns 技能清单原文 + 签名状态。
   * @throws ConfigError 签名包缺可信公钥 / 验签失败 / 签名包形状残缺。
   */
  public static classify(
    raw: unknown,
    source: string,
  ): { readonly skills: unknown; readonly signature: SkillSignatureState } {
    if (SkillManifestSigner.isSigned(raw)) {
      const trusted = (KernelEnv.current()[ENV.skillTrustedKey] ?? '').trim();
      if (trusted === '') {
        throw new ConfigError(
          `${String(source)}: 技能包带签名但未配置可信公钥（${ENV.skillTrustedKey}）——` +
            `未配置信任根时签名包一律拒绝，绝不把自签当已验证（fail-closed）`,
        );
      }
      if (!SkillManifestSigner.verify(raw, trusted)) {
        throw new ConfigError(
          `${String(source)}: 技能包验签失败（内容被改 / 签名被改 / 可信公钥不匹配）——fail-closed 拒绝加载`,
        );
      }
      return { skills: raw.skills, signature: 'verified' };
    }
    if (SkillManifestGuard.looksLikeSignatureCarrier(raw)) {
      // 有 signature/publicKey 痕迹但不是完整签名包：不得静默丢弃（旧实现直接当普通配置收下）。
      throw new ConfigError(
        `${String(source)}: 技能包签名字段残缺（需同时具备 version:1 / signature / publicKey / skills）——` +
          `无法验签即拒绝，不降级为未签名清单`,
      );
    }
    return { skills: raw, signature: 'unverified' };
  }

  /**
   * 是否带签名痕迹（`signature` 或 `publicKey` 任一存在）。
   * @param raw 原始 JSON。
   * @returns 是（残缺）签名包时为 true。
   */
  private static looksLikeSignatureCarrier(raw: unknown): boolean {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
    const record = raw as Record<string, unknown>;
    return 'signature' in record || 'publicKey' in record;
  }
}
