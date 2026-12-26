import type { AttestConfig } from '../../../contracts/ports/config/attestConfig.ts';
import { ConfigSliceFieldGuard } from '../configError/configSliceFieldGuard.ts';
import { toolExecutionSlice } from './toolExecutionSlice.ts';

/** 将 SDK 工具策略映射到启动切片，保留宿主是否显式指定外溢策略的信息。 */
export class ToolExecutionProjection {
  public static rawOf(config: AttestConfig) {
    return {
      native: Object.hasOwn(config, 'native') ? config.native : undefined,
      toolCallTimeoutMs: config.toolCallTimeoutMs,
      turnDiff: config.turnDiff,
      spillMaxInlineBytes: config.spillMaxInlineBytes,
      spillPreviewBytes: config.spillPreviewBytes,
    };
  }

  /** 仅独立装配基础端口时使用，正常启动直接传入已解析的快照。 */
  public static of(config: AttestConfig): ReturnType<typeof toolExecutionSlice.parse> {
    return ConfigSliceFieldGuard.parse(toolExecutionSlice.schema, ToolExecutionProjection.rawOf(config));
  }
}
