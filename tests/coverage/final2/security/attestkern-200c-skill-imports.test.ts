import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/skill/moireComposer.ts';
import * as mod1 from '../../../../src/kernel/skill/moireComposer/resolved.ts';
import * as mod2 from '../../../../src/kernel/skill/skill.ts';
import * as mod3 from '../../../../src/kernel/skill/skillActivationPlanner.ts';
import * as mod4 from '../../../../src/kernel/skill/skillActivationPlanner/skillActivationCandidate.ts';
import * as mod5 from '../../../../src/kernel/skill/skillActivationPlanner/skillActivationPlan.ts';
import * as mod6 from '../../../../src/kernel/skill/skillActivationPlanner/skillConflict.ts';
import * as mod7 from '../../../../src/kernel/skill/skillManifestSigner.ts';
import * as mod8 from '../../../../src/kernel/skill/skillManifestSigner/signedSkillManifest.ts';
import * as mod9 from '../../../../src/kernel/skill/skillMdCodec.ts';
import * as mod10 from '../../../../src/kernel/skill/skillMdCodec/yamlParse.ts';
import * as mod11 from '../../../../src/kernel/skill/skillMdDiscovery.ts';
import * as mod12 from '../../../../src/kernel/skill/skillMdDiscovery/skillMetadata.ts';
import * as mod13 from '../../../../src/kernel/skill/skillRegistry.ts';
import * as mod14 from '../../../../src/kernel/skill/skillRegistry/skillSelectOptions.ts';
import * as mod15 from '../../../../src/kernel/skill/skillRetriever.ts';
import * as mod16 from '../../../../src/kernel/skill/skillRetriever/skillRetrieveOptions.ts';
import * as mod17 from '../../../../src/kernel/skill/skillSparsifier.ts';
import * as mod18 from '../../../../src/kernel/skill/skillSparsifier/skillSparseOptions.ts';
import * as mod19 from '../../../../src/kernel/skill/skillSparsifier/sparseResult.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/skill` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['skill/moireComposer.ts', mod0],
  ['skill/moireComposer/resolved.ts', mod1],
  ['skill/skill.ts', mod2],
  ['skill/skillActivationPlanner.ts', mod3],
  ['skill/skillActivationPlanner/skillActivationCandidate.ts', mod4],
  ['skill/skillActivationPlanner/skillActivationPlan.ts', mod5],
  ['skill/skillActivationPlanner/skillConflict.ts', mod6],
  ['skill/skillManifestSigner.ts', mod7],
  ['skill/skillManifestSigner/signedSkillManifest.ts', mod8],
  ['skill/skillMdCodec.ts', mod9],
  ['skill/skillMdCodec/yamlParse.ts', mod10],
  ['skill/skillMdDiscovery.ts', mod11],
  ['skill/skillMdDiscovery/skillMetadata.ts', mod12],
  ['skill/skillRegistry.ts', mod13],
  ['skill/skillRegistry/skillSelectOptions.ts', mod14],
  ['skill/skillRetriever.ts', mod15],
  ['skill/skillRetriever/skillRetrieveOptions.ts', mod16],
  ['skill/skillSparsifier.ts', mod17],
  ['skill/skillSparsifier/skillSparseOptions.ts', mod18],
  ['skill/skillSparsifier/sparseResult.ts', mod19],
];

describe('attestkern-200c skill import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(20);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
