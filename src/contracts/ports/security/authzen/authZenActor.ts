/**
 * AuthZEN 请求中的主体身份（PEP 传入，不由 PDP 自行推断）。
 *
 * 与内核 `ToolContext.actor` 等域内身份类型解耦：本契约只表达 AuthZEN 1.0
 * `subject` 的最小结构，宿主适配器负责把域内身份映射进来。
 */
export interface AuthZenActor {
  /** 主体唯一标识（用户 / 服务账号 / 代理 id）。 */
  readonly id: string;
  /** 主体所属租户；跨租户决策必须显式给出，缺失不得由 PDP 猜测。 */
  readonly tenant?: string | undefined;
  /** 主体角色列表（未授权时为空数组，不省略）。 */
  readonly roles: readonly string[];
  /** 主体自定义属性（部门、 clearance 等；值域受限以防表达式注入）。 */
  readonly attributes?: Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined;
}
