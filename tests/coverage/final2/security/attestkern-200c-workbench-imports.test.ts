import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/workbench/projectSession.ts';
import * as mod1 from '../../../../src/kernel/workbench/projectSession/projectSessionLabels.ts';
import * as mod2 from '../../../../src/kernel/workbench/projectSession/projectSessionValues.ts';
import * as mod3 from '../../../../src/kernel/workbench/projectSession/sessionProjector.ts';
import * as mod4 from '../../../../src/kernel/workbench/projectSession/workbenchMessage.ts';
import * as mod5 from '../../../../src/kernel/workbench/projectSession/workbenchState.ts';
import * as mod6 from '../../../../src/kernel/workbench/workbenchHub.ts';
import * as mod7 from '../../../../src/kernel/workbench/workbenchHub/pendingAsk.ts';
import * as mod8 from '../../../../src/kernel/workbench/workbenchHub/pendingInternal.ts';
import * as mod9 from '../../../../src/kernel/workbench/workbenchHub/sessionInfo.ts';
import * as mod10 from '../../../../src/kernel/workbench/workbenchHub/sessionListener.ts';
import * as mod11 from '../../../../src/kernel/workbench/workbenchHub/workbenchHubOptions.ts';
import * as mod12 from '../../../../src/kernel/workbench/workbenchServer.ts';
import * as mod13 from '../../../../src/kernel/workbench/workbenchServer/httpError.ts';
import * as mod14 from '../../../../src/kernel/workbench/workbenchServer/workbenchListenAddress.ts';
import * as mod15 from '../../../../src/kernel/workbench/workbenchServer/workbenchServerOptions.ts';
import * as mod16 from '../../../../src/kernel/workbench/workbenchSessionAuthorizer.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/workbench` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['workbench/projectSession.ts', mod0],
  ['workbench/projectSession/projectSessionLabels.ts', mod1],
  ['workbench/projectSession/projectSessionValues.ts', mod2],
  ['workbench/projectSession/sessionProjector.ts', mod3],
  ['workbench/projectSession/workbenchMessage.ts', mod4],
  ['workbench/projectSession/workbenchState.ts', mod5],
  ['workbench/workbenchHub.ts', mod6],
  ['workbench/workbenchHub/pendingAsk.ts', mod7],
  ['workbench/workbenchHub/pendingInternal.ts', mod8],
  ['workbench/workbenchHub/sessionInfo.ts', mod9],
  ['workbench/workbenchHub/sessionListener.ts', mod10],
  ['workbench/workbenchHub/workbenchHubOptions.ts', mod11],
  ['workbench/workbenchServer.ts', mod12],
  ['workbench/workbenchServer/httpError.ts', mod13],
  ['workbench/workbenchServer/workbenchListenAddress.ts', mod14],
  ['workbench/workbenchServer/workbenchServerOptions.ts', mod15],
  ['workbench/workbenchSessionAuthorizer.ts', mod16],
];

describe('attestkern-200c workbench import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(17);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
