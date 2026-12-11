import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/search/bm25Index.ts';
import * as mod1 from '../../../../src/kernel/search/bm25Index/bm25Hit.ts';
import * as mod2 from '../../../../src/kernel/search/bm25Index/bm25Options.ts';
import * as mod3 from '../../../../src/kernel/search/bm25Index/postingList.ts';
import * as mod4 from '../../../../src/kernel/search/toolDiscovery.ts';
import * as mod5 from '../../../../src/kernel/search/toolIndex.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/search` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['search/bm25Index.ts', mod0],
  ['search/bm25Index/bm25Hit.ts', mod1],
  ['search/bm25Index/bm25Options.ts', mod2],
  ['search/bm25Index/postingList.ts', mod3],
  ['search/toolDiscovery.ts', mod4],
  ['search/toolIndex.ts', mod5],
];

describe('attestkern-200c search import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(6);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
