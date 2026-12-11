import type { PackAssetEntry } from './packAssetEntry.ts';
import type { PackPublisher } from "./packPublisher.ts";

/**
 * 资产包清单（被签名的正文 = 本结构去掉 `signature`）。
 *
 * `format` 是防误读的第一道闸：插件包用 `bundle.json`，资产包用 `asset-pack.json`，
 * 两者容器同为 zip，读取方按清单名分派（`assetPackCodec` 对缺清单/错清单显式报错，不猜）。
 */
export interface AssetPackManifest {
  /** 格式标识（恒 `attestkern-asset-pack`）。 */
  readonly format: 'attestkern-asset-pack';
  /** 清单版本（当前唯一合法值 1）。 */
  readonly version: 1;
  /** 包名（人类可读；进台账与报告）。 */
  readonly name: string;
  /** 发布者（验签公钥来源）。 */
  readonly publisher: PackPublisher;
  /** 签发时间（ISO；由签发方注入，编解码不读墙钟）。 */
  readonly issuedAt: string;
  /** 包内资产。 */
  readonly assets: readonly PackAssetEntry[];
  /** Ed25519 签名（base64；对规范化正文签名）。缺省 = 未签名包。 */
  readonly signature?: string | undefined;
}
