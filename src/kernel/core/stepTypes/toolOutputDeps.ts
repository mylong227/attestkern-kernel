import type { ToolResultPipelineOptions } from '../loop/toolResultPipeline/toolResultPipelineOptions.ts';
import type { ToolResultRecorderDeps } from './toolResultRecorderDeps.ts';

/** 结果处理管线和写入阶段共用同一监督端口。 */
export interface ToolOutputDeps {
  readonly pipeline: Required<Omit<ToolResultPipelineOptions, 'supervisor'>>;
  readonly recording: ToolResultRecorderDeps;
}
