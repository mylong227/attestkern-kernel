import type { SubagentPortsShape } from '../../contracts/ports/subagent/subagentPortsShape.ts';
import { WorkflowRunner as WorkflowEngine, type WorkflowRunnerOptions } from '../autonomy/workflowRunner.ts';
import { subagentRuntimeFactory } from './subagentRuntimeFactory.ts';

/** 为 /runtime 和 /embed 的独立工作流入口绑定子代装配，保留宿主传入的实时端口视图。 */
export class WorkflowRunner extends WorkflowEngine {
  public constructor(ports: SubagentPortsShape, options: WorkflowRunnerOptions = {}) {
    super(ports, options, subagentRuntimeFactory);
  }
}
