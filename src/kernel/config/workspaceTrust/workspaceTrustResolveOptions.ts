import type { FileConfig } from "../../../contracts/ports/config/fileConfig.ts";

/** 解析参数。 */
export interface WorkspaceTrustResolveOptions {
  /** 工作区根。 */
  readonly workspace: string;
  /** 项目级配置文件路径（缺省不读）。 */
  readonly projectPath?: string | undefined;
  /** 选中的 profile 路径（项目级或用户级；由调用方判定来源）。 */
  readonly profilePath?: string | undefined;
  /**
   * 已由 `profileLoader` 合并 `extends` 后的 profile 层。
   *
   * 为什么由调用方传入而不是本类 import `profileLoader`：那会形成
   * `configFile → workspaceTrust → profileLoader → configFile` 的依赖环（arch gate 实测新增 1 环）。
   * 调用方本来就要加载 profile，传入合并结果既避免重复读，也保住端口/分层方向。
   */
  readonly profileLayer?: Partial<FileConfig> | undefined;
  /** bundle 补丁文件清单（绝对路径）。 */
  readonly bundleFiles?: readonly string[] | undefined;
  /** 用户级根目录（测试注入）。 */
  readonly userHomedir?: string | undefined;
  /** 是否显式授权（`--trust-workspace`）。 */
  readonly grant: boolean;
  /** 授权时间（测试注入受控时钟）。 */
  readonly now?: Date | undefined;
}
