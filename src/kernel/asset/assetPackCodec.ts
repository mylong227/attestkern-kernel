/**
 * 资产包编解码（Wave D · ADR-0011）：`.ohb` 容器读写 + **Ed25519 非对称**签名与验签。
 *
 * ## 为什么是「非对称」而不是沿用插件包的 HMAC
 *
 * HMAC 的验签方必须持有签名密钥 ⇒ 「谁能验签」等于「谁能伪造」；分发场景下这是错的。
 * 本类验签用的是**清单里发布者的公钥**（`publisher.publicKeySsh`），
 * 因此任何第三方都能独立验签，而只有发布者能签。
 *
 * ## 容器与清单
 *
 * 容器仍是仓内既有的 `.ohb`（zip，复用 `Zip.zipStore/unzip`），但清单名为 `asset-pack.json`
 * ——与插件包的 `bundle.json` 语义隔离。读包时**按清单名分派**：缺清单、类型不符、
 * 或误把插件包当资产包喂进来，都显式报错（绝不 sniffing 猜）。
 *
 * ## 签名的保护范围（已知边界，ADR-0011 已登记）
 *
 * 签名覆盖**清单规范化正文**（固定键序、排除 `signature` 自身）。v1 的资产是清单内联 JSON，
 * 故「签了清单 = 签了全部内容」；将来若包内引入独立文件，必须先把文件摘要并入清单再签。
 *
 * @maturity L1 — 三类验签失败（无签名/坏签名/篡改）与容器误读判据钉死（含变异自证）
 * @maturityEvidence tests/unit/adapterCompletions.test.ts
 */
import { ErrorMessage } from '../util/errorMessage.ts';
import { verify as cryptoVerify, type KeyObject } from 'node:crypto';
import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity.ts';
import type { AssetPackManifest, PackPublisher } from '../../contracts/ports/asset/assetPack.ts';
import { Ed25519PublicKey } from '../util/ed25519PublicKey.ts';
import { Zip, type ZipEntry } from '../plugin/zip.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 包内清单条目名（与插件包的 `bundle.json` 语义隔离）。 */
export const ASSET_PACK_ENTRY = 'asset-pack.json';

/** 格式标识（写包与读包都校验它，防误读）。 */
const FORMAT = 'omniharness-asset-pack';

/** 验签结论（fail-closed：失败必带可行动原因）。 */
export type PackVerification =
  | {
      readonly ok: true;
      readonly publisher: PackPublisher;
      readonly signed: boolean;
      /**
       * 发布者是否**对上了外部信任根**（2026-11-07 审计 P1-4）。
       *
       * `signed:true` 只证明「包内公钥对应的私钥签了这份正文」，**不证明这把公钥是谁的**——
       * 自签包同样 `signed:true`。只有调用方提供信任根（publisher runtimeId → 公钥）且逐字
       * 匹配时 `anchored` 才为 true，安装器据此决定信任档（自签只能拿最外部档）。
       */
      readonly anchored: boolean;
    }
  | { readonly ok: false; readonly reason: string };

/** 发布者信任根：runtimeId → ssh-ed25519 公钥（由调用方显式提供；缺省则一切都是自签）。 */
export type PublisherTrust = Readonly<Record<string, string>>;

/** 签名身份的最小面（既有 `AgentIdentityPort` 结构性满足；只取签名需要的两个成员）。 */
export type PackSigningIdentity = Pick<AgentIdentityPort, 'sign' | 'publicKeySsh' | 'runtimeId'>;

/** 资产包编解码器（纯静态：无状态、确定性、不读 IO）。 */
export class AssetPackCodec {
  private constructor() {}

  /**
   * 清单的**规范化正文**（签名/验签的共同输入）。
   *
   * 固定键序 + 逐条资产固定键序：JSON 的对象键序在实现间不可依赖，若直接 `JSON.stringify`
   * 原对象，签名与验签可能算出不同字节 ⇒ 假失败（或更糟：为「让它过」而放宽比较）。
   * @param manifest 清单（`signature` 被排除——它是被保护对象，不是正文）
   * @returns 规范化 JSON 字符串
   */
  public static canonicalPayload(manifest: AssetPackManifest): string {
    return JSON.stringify({
      format: manifest.format,
      version: manifest.version,
      name: manifest.name,
      publisher: {
        runtimeId: manifest.publisher.runtimeId,
        publicKeySsh: manifest.publisher.publicKeySsh,
      },
      issuedAt: manifest.issuedAt,
      assets: manifest.assets.map((entry) => ({
        schemaKind: entry.schemaKind,
        name: entry.name,
        asset: entry.asset,
        parents: entry.parents ?? null,
        operator: entry.operator ?? null,
        governance: entry.governance ?? null,
      })),
    });
  }

  /**
   * 用发布者身份对清单签名，产出完整的签名清单。
   * @param manifest 未签名清单（`signature` 应为空）
   * @param identity 发布者身份（只用到 `sign` 与 `publicKeySsh`）
   * @returns 带签名的清单（新对象，不改原对象）
   */
  public static sign(
    manifest: AssetPackManifest,
    identity: PackSigningIdentity,
  ): AssetPackManifest {
    const publisher: PackPublisher = {
      runtimeId: manifest.publisher.runtimeId,
      publicKeySsh: identity.publicKeySsh(),
    };
    const payload = AssetPackCodec.canonicalPayload({ ...manifest, publisher });
    return { ...manifest, publisher, signature: identity.sign(payload) };
  }

  /**
   * 验签：无签名 / 坏签名 / 验签后篡改三类一律 `ok:false`（J9 的核心）。
   *
   * **来源锚定（2026-11-07 审计 P1-4）**：给出 `trustedPublishers` 时，包内公钥必须与信任根
   * 逐字一致且 runtimeId 在信任根内，否则判失败；未给出信任根时验签通过但 `anchored:false`
   * （自签只保证完整性，不保证来源）。
   *
   * @param manifest 待验清单
   * @param trustedPublishers 可选发布者信任根（runtimeId → ssh-ed25519 公钥）
   * @returns 验签结论（成功时回带发布者、是否签过名与是否锚定到信任根）
   */
  public static verify(
    manifest: AssetPackManifest,
    trustedPublishers?: PublisherTrust,
  ): PackVerification {
    if (manifest.format !== FORMAT) {
      return { ok: false, reason: KernelTexts.get('assetPackCodec.verify.reason.1', { arg0: String(manifest.format) }) };
    }
    const publicKey = AssetPackCodec.decodePublicKey(manifest.publisher);
    if (typeof publicKey === 'string') {
      return { ok: false, reason: publicKey };
    }
    if (manifest.signature === undefined || manifest.signature === '') {
      return { ok: false, reason: 'unsigned' };
    }
    try {
      const payload = AssetPackCodec.canonicalPayload(manifest);
      const ok = cryptoVerify(
        null,
        Buffer.from(payload, 'utf8'),
        publicKey,
        Buffer.from(manifest.signature, 'base64'),
      );
      if (!ok) {
        return { ok: false, reason: 'bad-signature' };
      }
    } catch (err) {
      return {
        ok: false,
        reason: `bad-signature:${ErrorMessage.of(err)}`,
      };
    }
    if (trustedPublishers === undefined) {
      return { ok: true, publisher: manifest.publisher, signed: true, anchored: false };
    }
    const expected = trustedPublishers[manifest.publisher.runtimeId];
    if (expected === undefined) {
      return {
        ok: false,
        reason: KernelTexts.get('assetPackCodec.verify.reason.2', { arg0: String(manifest.publisher.runtimeId) }),
      };
    }
    if (expected.trim() !== manifest.publisher.publicKeySsh.trim()) {
      return {
        ok: false,
        reason: KernelTexts.get('assetPackCodec.verify.reason.3', { arg0: String(manifest.publisher.runtimeId) }),
      };
    }
    return { ok: true, publisher: manifest.publisher, signed: true, anchored: true };
  }

  /**
   * 把清单封成 `.ohb` 字节（zip 容器，单一清单条目）。
   * @param manifest 清单（通常已签名）
   * @returns 包字节
   */
  public static encode(manifest: AssetPackManifest): Buffer {
    return Zip.zipStore([
      {
        name: ASSET_PACK_ENTRY,
        data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
      },
    ]);
  }

  /**
   * 解出清单（缺清单 / JSON 非法 / 误把插件包喂进来都在此显式报错）。
   * @param bytes 包字节
   * @returns 清单
   * @throws 容器或清单不可解析时抛错（fail-closed，绝不返回半个对象）
   */
  public static decode(bytes: Uint8Array): AssetPackManifest {
    const entries = Zip.unzip(Buffer.from(bytes));
    const entry = entries.find((e: ZipEntry) => e.name === ASSET_PACK_ENTRY);
    if (entry === undefined) {
      const names = entries.map((e: ZipEntry) => e.name).join(', ');
      throw new Error(
        KernelTexts.get('assetPackCodec.decode.error.1', { arg0: String(ASSET_PACK_ENTRY), arg1: String(names === '' ? KernelTexts.get('assetPackCodec.decode.text.1') : names) }),
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(entry.data.toString('utf8'));
    } catch (err) {
      throw new Error(KernelTexts.get('assetPackCodec.decode.error.2', { arg0: String(ErrorMessage.of(err)) }));
    }
    return AssetPackCodec.asManifest(parsed);
  }

  /**
   * 结构校验（收窄 `unknown` → `AssetPackManifest`）：字段缺失/类型不符即抛。
   * @param value 待收窄值
   * @returns 清单
   * @throws 结构非法时抛错
   */
  private static asManifest(value: unknown): AssetPackManifest {
    if (typeof value !== 'object' || value === null) {
      throw new Error(KernelTexts.get('assetPackCodec.asManifest.error.1'));
    }
    const record = value as Partial<AssetPackManifest>;
    if (record.format !== FORMAT) {
      throw new Error(KernelTexts.get('assetPackCodec.asManifest.error.2', { arg0: String(record.format), arg1: String(FORMAT) }));
    }
    if (record.version !== 1) {
      throw new Error(KernelTexts.get('assetPackCodec.asManifest.error.3', { arg0: String(record.version) }));
    }
    if (typeof record.name !== 'string' || record.name.trim() === '') {
      throw new Error(KernelTexts.get('assetPackCodec.asManifest.error.4'));
    }
    if (
      typeof record.publisher !== 'object' ||
      record.publisher === null ||
      typeof record.publisher.publicKeySsh !== 'string' ||
      typeof record.publisher.runtimeId !== 'string'
    ) {
      throw new Error(KernelTexts.get('assetPackCodec.asManifest.error.5'));
    }
    if (typeof record.issuedAt !== 'string') {
      throw new Error(KernelTexts.get('assetPackCodec.asManifest.error.6'));
    }
    if (!Array.isArray(record.assets)) {
      throw new Error(KernelTexts.get('assetPackCodec.asManifest.error.7'));
    }
    return record as AssetPackManifest;
  }

  /**
   * 解出发布者公钥（`ssh-ed25519 <base64>` → KeyObject）。
   *
   * 为什么自己解：仓内既有身份适配器只提供**自己的**公钥编码，没有「拿别人的公钥验签」这条路；
   * 而分发层必须能用发布者公钥验签。格式是 RFC 4253 的 SSH 字符串（4 字节大端长度 + 内容），
   * 32 字节原始密钥套上 RFC 8410 的 SPKI 前缀即可交给 `node:crypto`。
   * @param publisher 发布者
   * @returns 公钥；格式非法时返回**可读原因**（字符串）
   */
  private static decodePublicKey(publisher: PackPublisher): KeyObject | string {
    // 委托公共工具：同一份 ssh-ed25519 → SPKI 解码被分发层（本文件）与其他分发方共用，
    // 两处各写一份必然漂移——尤其「公钥格式非法」这类 fail-closed 分支。
    return Ed25519PublicKey.decodeSsh(publisher.publicKeySsh);
  }
}
