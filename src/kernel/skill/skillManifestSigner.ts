/**
 * 技能包验签（2026-10-22，P1-5 第二片；R4/p09-5 口径收口）。
 *
 * 签名对象是**声明式技能子集**的规范化 JSON（name/description/instructions/tags，按 name 排序），
 * 使用 Ed25519（Node 内置 crypto）。
 *
 * ## 验签口径（R4/p09-5）
 *
 * - `verify(manifest, trustedPublicKeyPem)`：**可信公钥必填**——只用调用方给的信任根验签。
 *   旧实现的缺省行为是「没给可信公钥就用包内公钥」（自签即通过），与本类注释承诺的
 *   「未配置可信公钥的签名包一律拒绝」相反；默认参数已删除，语义由签名强制。
 * - `verifyIntegrityOnly(manifest)`：显式命名的「只保证完整性、不保证来源」（自签可用），
 *   调用方必须写出这个方法名，读代码的人能看出它没验来源。
 *
 * 加载侧接线（`--skills` / `config.skills` 共用）：`SkillManifestGuard` 在归一化前强制
 * 走 `verify`，缺可信公钥即 `ConfigError`。
 */
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import type { SkillEntry } from '../../contracts/ports/skill/skillEntry.ts';
import { CanonicalOrder } from '../../foundation/canonicalOrder.ts';
import type { SignedSkillManifest } from "./skillManifestSigner/signedSkillManifest.ts";
export type { SignedSkillManifest } from "./skillManifestSigner/signedSkillManifest.ts";

/**
 * 技能包签名器（纯函数 + 注入密钥）。
 */
export class SkillManifestSigner {
  /**
   * 规范化负载（确定性：技能按 name 排序、只保留声明式字段）。
   * @param skills 技能清单。
   * @returns 规范化 JSON 字符串。
   */
  public static canonical(skills: readonly SkillEntry[]): string {
    const normalized = [...skills]
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        ...(skill.tags !== undefined ? { tags: [...skill.tags].sort() } : {}),
      }))
      .sort((a, b) => CanonicalOrder.compare(a.name, b.name));
    return JSON.stringify({ version: 1, skills: normalized });
  }

  /**
   * 签名技能包。
   * @param skills 技能清单。
   * @param privateKeyPem Ed25519 私钥（PKCS8 PEM）。
   * @returns 签名包。
   */
  public static sign(skills: readonly SkillEntry[], privateKeyPem: string): SignedSkillManifest {
    const payload = Buffer.from(SkillManifestSigner.canonical(skills), 'utf8');
    const signature = sign(null, payload, createPrivateKey(privateKeyPem));
    return {
      version: 1,
      skills,
      publicKey: createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' }).toString(),
      signature: signature.toString('base64'),
    };
  }

  /**
   * 用**可信公钥**验签（来源已证明）。
   *
   * 不看包内 `publicKey`：信任根只能来自调用方（`ATTESTKERN_SKILL_TRUSTED_KEY` / 宿主注入），
   * 否则「篡改者换掉包内公钥再自签」即可通过。
   * @param manifest 签名包。
   * @param trustedPublicKeyPem 可信公钥（PEM，必填）。
   * @returns 验签通过为 true（公钥不可用/签名不符/内容被改一律 false，不抛）。
   */
  public static verify(manifest: SignedSkillManifest, trustedPublicKeyPem: string): boolean {
    const trusted = trustedPublicKeyPem.trim();
    if (trusted === '') return false;
    try {
      const payload = Buffer.from(SkillManifestSigner.canonical(manifest.skills), 'utf8');
      return verify(
        null,
        payload,
        createPublicKey(trusted),
        Buffer.from(manifest.signature, 'base64'),
      );
    } catch {
      return false;
    }
  }

  /**
   * **只验完整性**（用包内公钥；可被自签伪造，不证明来源）。
   *
   * 任何「来源可信」的判定都不得用本方法——它的名字就是它不做的事。
   * @param manifest 签名包。
   * @returns 内容与包内签名一致为 true。
   */
  public static verifyIntegrityOnly(manifest: SignedSkillManifest): boolean {
    try {
      const payload = Buffer.from(SkillManifestSigner.canonical(manifest.skills), 'utf8');
      return verify(
        null,
        payload,
        createPublicKey(manifest.publicKey),
        Buffer.from(manifest.signature, 'base64'),
      );
    } catch {
      return false;
    }
  }

  /**
   * 判断 JSON 是否为签名包形状。
   * @param raw 解析后的 JSON。
   * @returns 是签名包时为 true。
   */
  public static isSigned(raw: unknown): raw is SignedSkillManifest {
    return (
      typeof raw === 'object' &&
      raw !== null &&
      (raw as Record<string, unknown>)['version'] === 1 &&
      typeof (raw as Record<string, unknown>)['signature'] === 'string' &&
      typeof (raw as Record<string, unknown>)['publicKey'] === 'string' &&
      Array.isArray((raw as Record<string, unknown>)['skills'])
    );
  }
}
