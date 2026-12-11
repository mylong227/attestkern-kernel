import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/maintenance/maintenanceRunner.ts';
import * as mod1 from '../../../../src/kernel/maintenance/maintenanceRunner/maintenanceOptions.ts';
import * as mod2 from '../../../../src/kernel/maintenance/maintenanceRunner/maintenanceReport.ts';
import * as mod3 from '../../../../src/kernel/maintenance/serveInstance.ts';
import * as mod4 from '../../../../src/kernel/maintenance/serveInstance/serveInstanceRecord.ts';
import * as mod5 from '../../../../src/kernel/maintenance/sessionGc.ts';
import * as mod6 from '../../../../src/kernel/maintenance/sessionGc/sessionGcOptions.ts';
import * as mod7 from '../../../../src/kernel/maintenance/sessionGc/sessionGcReport.ts';
import * as mod8 from '../../../../src/kernel/maintenance/sessionGc/sessionGroup.ts';
import * as mod9 from '../../../../src/kernel/maintenance/sessionStorageLocation.ts';
import * as mod10 from '../../../../src/kernel/maintenance/tmpSweep.ts';
import * as mod11 from '../../../../src/kernel/maintenance/tmpSweep/tmpEntry.ts';
import * as mod12 from '../../../../src/kernel/maintenance/tmpSweep/tmpSweepOptions.ts';
import * as mod13 from '../../../../src/kernel/maintenance/tmpSweep/tmpSweepReport.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/maintenance` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['maintenance/maintenanceRunner.ts', mod0],
  ['maintenance/maintenanceRunner/maintenanceOptions.ts', mod1],
  ['maintenance/maintenanceRunner/maintenanceReport.ts', mod2],
  ['maintenance/serveInstance.ts', mod3],
  ['maintenance/serveInstance/serveInstanceRecord.ts', mod4],
  ['maintenance/sessionGc.ts', mod5],
  ['maintenance/sessionGc/sessionGcOptions.ts', mod6],
  ['maintenance/sessionGc/sessionGcReport.ts', mod7],
  ['maintenance/sessionGc/sessionGroup.ts', mod8],
  ['maintenance/sessionStorageLocation.ts', mod9],
  ['maintenance/tmpSweep.ts', mod10],
  ['maintenance/tmpSweep/tmpEntry.ts', mod11],
  ['maintenance/tmpSweep/tmpSweepOptions.ts', mod12],
  ['maintenance/tmpSweep/tmpSweepReport.ts', mod13],
];

describe('attestkern-200c maintenance import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(14);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
