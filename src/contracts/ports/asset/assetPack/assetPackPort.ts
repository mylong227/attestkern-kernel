import type { AssetPackInstallRequest } from "./assetPackInstallRequest.ts";
import type { InstallReport } from "./installReport.ts";
import type { RegistryMetadata } from "./registryMetadata.ts";

/** 资产包端口（L4）：装包 + 元数据导出。 */
export interface AssetPackPort {
  /**
   * 安装一个签名资产包（验签 → 全量预检 → 档位收紧 → 注册 + 台账）。
   * @param request 安装请求（包字节 + 是否要求签名）
   * @returns 安装报告（fail-closed：任何一步不过即整包拒，`rejectedReason` 可行动）
   */
  install(request: AssetPackInstallRequest): Promise<InstallReport>;
  /**
   * 导出某类型的只读元数据（不存在该类型时 undefined）。
   * @param kind 类型键
   * @returns MCP Registry 风格元数据或 undefined
   */
  metadataFor(kind: string): RegistryMetadata | undefined;
}
