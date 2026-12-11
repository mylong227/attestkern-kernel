import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/transport/lineTransport.ts';
import * as mod1 from '../../../../src/kernel/transport/webSocketSdkSocket.ts';
import * as mod2 from '../../../../src/kernel/transport/webSocketSdkSocket/minimalWebSocket.ts';
import * as mod3 from '../../../../src/kernel/transport/wsConnection.ts';
import * as mod4 from '../../../../src/kernel/transport/wsConnection/wsConnection.ts';
import * as mod5 from '../../../../src/kernel/transport/wsConnection/wsServer.ts';
import * as mod6 from '../../../../src/kernel/transport/wsFrameCodec.ts';
import * as mod7 from '../../../../src/kernel/transport/wsFrameCodec/wsFrameStep.ts';
import * as mod8 from '../../../../src/kernel/transport/wsFrameCodec/wsParsedFrame.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/transport` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['transport/lineTransport.ts', mod0],
  ['transport/webSocketSdkSocket.ts', mod1],
  ['transport/webSocketSdkSocket/minimalWebSocket.ts', mod2],
  ['transport/wsConnection.ts', mod3],
  ['transport/wsConnection/wsConnection.ts', mod4],
  ['transport/wsConnection/wsServer.ts', mod5],
  ['transport/wsFrameCodec.ts', mod6],
  ['transport/wsFrameCodec/wsFrameStep.ts', mod7],
  ['transport/wsFrameCodec/wsParsedFrame.ts', mod8],
];

describe('attestkern-200c transport import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(9);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
