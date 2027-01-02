import type { ResolvedContextPolicy } from '../config/resolvedContextPolicy.ts';
import type { RetrievalContextPolicy } from '../context/retrievalContextPort/retrievalContextPolicy.ts';
import type { RepoMapInjectorFactoryPort } from '../context/repoMapInjectorFactoryPort.ts';
import type { ToolIntentMode } from '../security/toolIntent/toolIntentMode.ts';
import type { RuntimeFlagsPort } from './runtimeFlagsPort.ts';

/** 一次启动共享的只读策略。子代保留自己的步数、沙箱与会话资源。 */
export interface RuntimeStartupPolicy {
  /** 组合根传递已解析的分组配置，旧的手工端口可省略。 */
  readonly slices?: Readonly<Record<string, unknown>>;
  readonly envSnapshot: Readonly<NodeJS.ProcessEnv>;
  readonly flags: RuntimeFlagsPort;
  readonly intentPolicyMode: ToolIntentMode;
  readonly repoMapInjectorFactory: RepoMapInjectorFactoryPort;
  readonly contextPolicy: ResolvedContextPolicy;
  readonly retrievalContextPolicy: RetrievalContextPolicy;
  readonly httpMaxConnections: number;
  readonly toolCallTimeoutMs: number;
  readonly nativeTokenAccounting: boolean;
  readonly approvalSuspend: boolean | undefined;
  /** 挂起审批的恢复有效期（毫秒，SA-02）：缺省 undefined = 门禁常量 24h；<=0 不设有效期。 */
  readonly approvalResumeTtlMs: number | undefined;
}
