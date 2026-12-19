import type { ProjectInstructionsLoadOptions } from './projectInstructionsLoadOptions.ts';
import type { ProjectInstructionsLoadResult } from './projectInstructionsLoadResult.ts';

/**
 * 常驻指令加载入口（端口，供 core 消费）。
 *
 * 加载器由组合根构造并持有实例级缓存；core 只认此端口，不 import context 实现。
 */
export interface ProjectInstructionsLoaderPort {
  /** 带实例级缓存的加载；无可用指令时返回 null。 */
  loadCached(options: ProjectInstructionsLoadOptions): Promise<ProjectInstructionsLoadResult | null>;
}
