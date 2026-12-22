import type { ResolvedContextPolicy } from '../config/resolvedContextPolicy.ts';
import type { RetrievalContextPolicy } from '../context/retrievalContextPort/retrievalContextPolicy.ts';
import type { RepoMapInjectorFactoryPort } from '../context/repoMapInjectorFactoryPort.ts';
import type { ToolIntentMode } from '../security/toolIntent/toolIntentMode.ts';
import type { RuntimeFlagsPort } from './runtimeFlagsPort.ts';

/** 一次启动共享的只读策略。子代保留自己的步数、沙箱与会话资源。 */
export interface RuntimeStartupPolicy {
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
}
