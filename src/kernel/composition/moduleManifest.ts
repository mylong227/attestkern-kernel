import { z } from 'zod';

import type { ConfigSlice } from '../config/slices/configSlice.ts';
import type { ModuleContribution } from './moduleContribution.ts';
import { costBudgetSlice } from '../config/slices/costBudgetSlice.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import { runtimePolicySlice } from '../config/slices/runtimePolicySlice.ts';
import { repoMapCacheSlice } from '../config/slices/repoMapCacheSlice.ts';
import { toolExecutionSlice } from '../config/slices/toolExecutionSlice.ts';
import { modelAccessSlice } from '../config/slices/modelAccessSlice.ts';

/**
 * 已登记模块清单（显式、具名、静态；不扫描目录、不靠导入副作用自注册）。
 * 阶段 1 只登记首条垂直链；后续模块按 ADR-001 的临时归属逐项加入。
 */
export const MODULE_MANIFEST: ReadonlyArray<ModuleContribution> = Object.freeze([
  Object.freeze({
    id: 'model-access',
    requires: Object.freeze([]),
    configSlices: Object.freeze([modelAccessSlice]),
    requiredPorts: Object.freeze([]),
    optionalPorts: Object.freeze([]),
  }),
  Object.freeze({
    id: 'cost-control',
    requires: Object.freeze([]),
    configSlices: Object.freeze([costBudgetSlice]),
    requiredPorts: Object.freeze([]),
    optionalPorts: Object.freeze([]),
  }),
  Object.freeze({
    id: 'tools',
    requires: Object.freeze([]),
    configSlices: Object.freeze([runtimeLimits.slice, toolExecutionSlice]),
    requiredPorts: Object.freeze([]),
    optionalPorts: Object.freeze([]),
  }),
  Object.freeze({
    id: 'runtime-core',
    requires: Object.freeze([]),
    configSlices: Object.freeze([runtimePolicySlice]),
    requiredPorts: Object.freeze([]),
    optionalPorts: Object.freeze([]),
  }),
  Object.freeze({
    id: 'context-memory',
    requires: Object.freeze([]),
    configSlices: Object.freeze([repoMapCacheSlice]),
    requiredPorts: Object.freeze([]),
    optionalPorts: Object.freeze([]),
  }),
]);

/**
 * 汇总清单里的全部分片（去重，供 ConfigComposer 构造；唯一组装点）。
 * 纯值计算：模块清单是静态冻结常量，此处一次性归并，无运行时可变状态。
 */
export const MANIFEST_SLICES: ReadonlyArray<ConfigSlice<z.ZodType>> = (() => {
  const seen = new Set<string>();
  const out: ConfigSlice<z.ZodType>[] = [];
  for (const module of MODULE_MANIFEST) {
    for (const slice of module.configSlices) {
      if (!seen.has(slice.id)) {
        seen.add(slice.id);
        out.push(slice);
      }
    }
  }
  return Object.freeze(out);
})();
