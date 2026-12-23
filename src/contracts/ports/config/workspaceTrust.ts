/**
 * 工作区信任决策（端口层，纯类型）。
 *
 * 背景：项目级 `attestkern.json` 与 `.attestkern/bundle-patches/*.json` 是**工作区输入**，
 * 可声明 `mcpServers`（启动即 spawn）、`approval`/`sandbox`（降权）、`baseUrl`（改变凭据去向）。
 * 本类型是「这份工作区配置是否被信任、哪些键因此被忽略」的只读结论，供 CLI/UI 展示与
 * `ConfigFile.loadLayered` 过滤使用；不含 IO，便于判据单测。
 *
 * 与插件签名/进程隔离的关系：正交。插件签名管「制品」，本决策管「工作区配置」。
 */

/** 信任模式：trusted 应用工作区权威键；restricted 只应用只读语义键。 */
export { WORKSPACE_TRUST_MODES } from './workspaceTrust/workspaceTrustMode.ts';
export type { WorkspaceTrustDecision } from "./workspaceTrust/workspaceTrustDecision.ts";
export type { WorkspaceTrustIgnoredKey } from "./workspaceTrust/workspaceTrustIgnoredKey.ts";
export type { WorkspaceTrustIgnoreReason } from "./workspaceTrust/workspaceTrustIgnoreReason.ts";
export type { WorkspaceTrustMode } from "./workspaceTrust/workspaceTrustMode.ts";
export type { WorkspaceTrustSource } from "./workspaceTrust/workspaceTrustSource.ts";

/** 被忽略键的来源层。 */
export { WORKSPACE_TRUST_SOURCES } from './workspaceTrust/workspaceTrustSource.ts';

/** 忽略原因：未信任工作区，或触碰不可降级的策略地板。 */
export { WORKSPACE_TRUST_IGNORE_REASONS } from './workspaceTrust/workspaceTrustIgnoreReason.ts';
