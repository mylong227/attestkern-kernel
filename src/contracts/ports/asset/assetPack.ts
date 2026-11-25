/**
 * 签名资产包端口（Wave D · ADR-0011 / EVOLVIX_SPEC §2 L4）。
 *
 * ## 契约边界（哪些事这里**不**做）
 *
 * - **不读文件、不验签、不装配**：本文件只声明「一个包长什么样、装进去得到什么报告、元数据长什么样」；
 *   编解码在 `src/kernel/asset/assetPackCodec.ts`，安装流水线在 `src/kernel/asset/assetPackInstaller.ts`；
 * - **不解释信任**：档位只声明「请求值」，是否可接受由安装流水线按「只可收紧」判据决定（§6 矩阵）。
 *
 * ## 失败语义（fail-closed 三条，沿 ADR-0011）
 *
 * 1. 无签名 / 坏签名 / 验签后篡改 ⇒ **整包拒**（严格档默认开；非严格档只用于本地开发且如实标 `unsigned`）；
 * 2. 任一资产过不了其类型的 `validate` ⇒ **整包拒**（不留部分安装）；
 * 3. 无台账 ⇒ **拒装**（无账不生效，与 Wave A/B 同一条纪律）。
 */
export type { PackAssetEntry } from "./assetPack/packAssetEntry.ts";

export type { AssetPackInstallRequest } from "./assetPack/assetPackInstallRequest.ts";
export type { AssetPackManifest } from "./assetPack/assetPackManifest.ts";
export type { AssetPackPort } from "./assetPack/assetPackPort.ts";
export type { InstallReport } from "./assetPack/installReport.ts";
export type { PackPublisher } from "./assetPack/packPublisher.ts";
export type { RegistryMetadata } from "./assetPack/registryMetadata.ts";
