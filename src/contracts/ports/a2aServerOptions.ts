import type { AgentPort } from './runtime/agent/agentPort.ts';
import type { A2aAgentCard } from './a2aAgentCard.ts';
import type { A2aServerDefaults } from './a2aServerDefaults.ts';
import type { HostFacade } from './host/hostFacade.ts';

/** A2A 1.0 JSON-RPC 服务；监听及任务容量由组合根从 defaults/a2a.json 读取并注入。 */
export interface A2aServerOptions {
  readonly agent: AgentPort;
  /**
   * 宿主能力门面（阶段3步骤3.4-c3-f，必填）：鉴权/端口分配等能力经此注入，
   * 协议层不 import kernel 实现。由组合根 A2aHost 或测试 fixture 提供。
   * 名字避开绑定主机字段 `host`。
   */
  readonly hostFacade: HostFacade;
  /**
   * 运行默认参数（阶段3步骤3.4-c3-d，组合根注入）。
   *
   * 组合根读取 `defaults/a2a.json`、校验后注入；协议层只消费本结构，不再自己读文件。
   * 这是构造必需项，保证默认值单一真相源在数据文件、测试与生产走同一份。
   */
  readonly defaults: A2aServerDefaults;
  readonly host?: string;
  readonly port?: number;
  /**
   * 单令牌（可选）。
   *
   * 与 {@link A2aServerOptions.tenantTokens} **互斥**：配了租户令牌时不接受单令牌（配置为
   * 错误，而不是静默忽略其中一个）。
   */
  readonly token?: string;
  /**
   * 租户准入清单（可选）。
   *
   * **仅命名空间、非鉴权隔离**（2026-12-12 CR5/p26-4）：未配置
   * {@link A2aServerOptions.tenantTokens} 时，tenant 是**客户端自述值**——持令牌者写另一个
   * 受准租户即可 ListTasks/GetTask/CancelTask 乃至续跑其挂起任务。要真正隔离租户，请配置
   * `tenantTokens`（租户由匹配的令牌推出）。
   */
  readonly allowedTenants?: readonly string[];
  /**
   * 租户 → 令牌表（可选，2026-12-12 CR5/p26-4）。
   *
   * 配置后：请求必须携带匹配的 Bearer 令牌，**租户由令牌推出**（请求里的 `tenant` 若存在只做
   * 一致性校验，不符即拒），令牌错误/缺失一律按「租户不可访问」拒绝。未配置时保留旧行为
   * （`allowedTenants` 命名空间准入）。与 `token` 互斥。
   */
  readonly tenantTokens?: Readonly<Record<string, string>>;
  readonly maxTasks?: number;
  readonly maxBodyBytes?: number;
  /** 自定义发布卡片必须经宿主信任公钥验签，端点须与实际监听一致。 */
  readonly card?: { readonly value: A2aAgentCard; readonly trustedSpki: string };
}
