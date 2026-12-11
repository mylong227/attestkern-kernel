import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/capability/capabilityEvaluator.ts';
import * as mod1 from '../../../../src/kernel/capability/capabilityEvaluator/capabilityEvaluatorOptions.ts';
import * as mod2 from '../../../../src/kernel/capability/capabilityRegistry.ts';
import * as mod3 from '../../../../src/kernel/capability/capabilityRegistry/capabilityRegistryOptions.ts';
import * as mod4 from '../../../../src/kernel/capability/capabilitySchemaRegistry.ts';
import * as mod5 from '../../../../src/kernel/capability/schemas/skillSchema.ts';
import * as mod6 from '../../../../src/kernel/capability/schemas/wasmSkillSchema.ts';
import * as mod7 from '../../../../src/kernel/capability/schemas/wasmSkillSchema/wasmSkillAsset.ts';
import * as mod8 from '../../../../src/kernel/capability/schemas/workflowTemplateSchema.ts';
import * as mod9 from '../../../../src/kernel/capability/schemas/workflowTemplateSchema/workflowStep.ts';
import * as mod10 from '../../../../src/kernel/capability/schemas/workflowTemplateSchema/workflowTemplate.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/capability` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['capability/capabilityEvaluator.ts', mod0],
  ['capability/capabilityEvaluator/capabilityEvaluatorOptions.ts', mod1],
  ['capability/capabilityRegistry.ts', mod2],
  ['capability/capabilityRegistry/capabilityRegistryOptions.ts', mod3],
  ['capability/capabilitySchemaRegistry.ts', mod4],
  ['capability/schemas/skillSchema.ts', mod5],
  ['capability/schemas/wasmSkillSchema.ts', mod6],
  ['capability/schemas/wasmSkillSchema/wasmSkillAsset.ts', mod7],
  ['capability/schemas/workflowTemplateSchema.ts', mod8],
  ['capability/schemas/workflowTemplateSchema/workflowStep.ts', mod9],
  ['capability/schemas/workflowTemplateSchema/workflowTemplate.ts', mod10],
];

describe('attestkern-200c capability import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(11);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
