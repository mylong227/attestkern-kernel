/**
 * A2A 桥的生产默认（组合根侧）。
 *
 * `a2aTaskExecutor`（协议层）只认注入缝：子代理构造器 / 任务执行器 / 工具收窄机制。
 * 把内核机制（子代理工厂、Agent 主循环、FilteredToolPort）接到缝上的**生产实现**住在这里——
 * 组合根是唯一允许同时看到 kernel 实现与 protocols 注入类型的层（依赖规则 3 的已声明例外）。
 * 由此协议层对 `core` / `subagent` 的感知归零，`kernel/protocolsSupport.ts` 不再导出这些符号。
 */
import { Agent } from '../core/agent.ts';
import { FilteredToolPort } from '../core/filteredToolPort.ts';
import { subagentRuntimeFactory } from '../subagent/subagentRuntimeFactory.ts';
import { SubagentPorts } from '../subagent/subagentPorts.ts';
import type {
  A2aAgentRunner,
  SubagentBuilder,
  ToolFilter,
} from '../../protocols/a2a/a2aTaskExecutor.ts';

/**
 * 生产默认：子代理运行时构造。
 * 从父运行时抽取隔离端口（存储 / 事件 / 审批等子集），配受限工具面，装配独立子运行时。
 */
export const a2aBuildSubagent: SubagentBuilder = (runtime, tools, events, maxSteps) =>
  subagentRuntimeFactory.build(SubagentPorts.portsOf(runtime), tools, events, maxSteps);

/**
 * 生产默认：任务执行器——在父进程内跑一个 Agent 主循环。
 * 绑定 taskId 作为会话 id（事件流归属一致），并在 abort 时取消该会话的在跑回合。
 */
export const a2aRunTask: A2aAgentRunner = async (runtime, task, taskId, signal) => {
  const agent = new Agent(runtime);
  const onAbort = (): void => {
    agent.cancelCurrentRun('user', taskId);
  };
  if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true });
  try {
    return taskId === undefined
      ? await agent.runTask(task)
      : await agent.runTask(task, undefined, undefined, taskId);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
};

/**
 * 生产默认：工具收窄机制——FilteredToolPort 包装（allow 谓词由
 * `a2aTaskExecutor` 的 fail-closed 策略给出：剔除写类 + 授权交集）。
 */
export const a2aFilterTools: ToolFilter = (tools, allow) => new FilteredToolPort(tools, allow);
