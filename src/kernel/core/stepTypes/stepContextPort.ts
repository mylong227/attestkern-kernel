import type { RequestOverhead } from '../../../contracts/ports/context/contextCompactor/requestOverhead.ts';
import type { ModelMessage } from '../../../contracts/ports/model/model.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';

/** 单步只消费模型消息、已筛选工具与前缀计量，临时压缩不能推进持久游标。 */
export interface StepContextPort {
  buildMessages(overhead?: RequestOverhead, force?: boolean, notices?: readonly string[]): Promise<readonly ModelMessage[]>;
  buildEphemeralMessages(overhead?: RequestOverhead): Promise<readonly ModelMessage[]>;
  effectiveTools(): ToolDefinition[];
  readonly prefixReuseRatioOfLastBuild: number | undefined;
  readonly toolsPrefixReuseRatioOfLastBuild: number | undefined;
  rewindCompactionState(): void;
}
