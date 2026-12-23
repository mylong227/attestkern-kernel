import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { RegistryToolPort } from "../../adapters/tool/registryToolPort.ts";

/** `BuiltinTools.assemble` 的装配产物：装饰后端口 + 裸注册表（插件工具注册落点，见 PluginStackAssembler）。 */
export interface DefaultToolsResult {
  /** 装饰后的工具端口（主循环消费）。 */
  readonly port: ToolPort;
  /** 裸注册表（插件体系经注册-只读视图挂载工具）。 */
  readonly registry: RegistryToolPort;
}
