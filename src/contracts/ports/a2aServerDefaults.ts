/**
 * A2A 服务的运行默认参数（阶段3步骤3.4-c3-d）。
 *
 * 这五个值来自 `defaults/a2a.json`（随包发布的数据文件），由组合根在装配期读取、校验后注入
 * 到 `A2aServerOptions`。协议层 `A2aHttpServer` 只消费本结构，不再自己读文件——I/O 留在组合根，
 * 协议层零内核实现依赖。数据真相源仍是 `defaults/a2a.json`，本类型只是它的类型化投影。
 */
export interface A2aServerDefaults {
  /** 默认监听主机。 */
  readonly host: string;
  /** 默认端口（0 = 内核分配）。 */
  readonly port: number;
  /** 默认请求体字节上限。 */
  readonly maxBodyBytes: number;
  /** 默认最大任务数。 */
  readonly maxTasks: number;
  /** 默认请求超时毫秒。 */
  readonly requestTimeoutMs: number;
}
