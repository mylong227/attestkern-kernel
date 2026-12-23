import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { RegistryToolPort } from './registryToolPort.ts';

/** 工具包按声明顺序安装。派生任务只转交已装饰端口，注册始终落到同一张原表。 */
export interface ToolPackage {
  readonly id: string;
  readonly install: (registry: RegistryToolPort, port: ToolPort) => void;
  readonly decorate?: (inner: ToolPort) => ToolPort;
}
