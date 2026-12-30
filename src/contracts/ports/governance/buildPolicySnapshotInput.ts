
import type { PolicySnapshot } from '../runtime/policySnapshot.ts';

/** 构建策略快照所需的**可确定性序列化**的策略事实。 */
export interface BuildPolicySnapshotInput {
  readonly origin?: PolicySnapshot['origin'];
  /** 审批端口名（`Runtime.approvals.name`）。 */
  readonly approval: string;
  /** 沙箱端口名（`Runtime.sandbox.name`）。 */
  readonly sandbox: string;
  /** RBAC 配置（关闭时传 `{ enabled: false }`）。 */
  readonly rbac: {
    readonly enabled: boolean;
    readonly role?: string | undefined;
    readonly roles?: Readonly<Record<string, unknown>> | undefined;
  };
  /** 注入护栏生效模式（off / shadow / enforce）。 */
  readonly promptInjectionGuard: string;
  /** 来源污点护栏生效模式（off / shadow / enforce）。 */
  readonly provenanceGuard: string;
  /** 工具意图策略模式（off / shadow / enforce）。 */
  readonly intentPolicy: string;
  /** 自验证回环是否开启。 */
  readonly selfVerify: boolean;
  /** 长期记忆是否只注入可信事实。 */
  readonly memoryTrustedOnly: boolean;
  /** 是否计划模式。 */
  readonly planMode: boolean;
  /** 工具暴露规划模式（off / plan）。 */
  readonly exposureMode: string;
  /** 本回合工具名（调用方可传未排序清单）。 */
  readonly tools: readonly string[];
}
