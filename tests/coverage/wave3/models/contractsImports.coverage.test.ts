/**
 * 覆盖率补测（wave3 / models）：contracts 下零覆盖的类型/常量桶与小实现文件。
 *
 * 这些文件只承载类型别名或常量，没有行为可断言；以值导入（而非 `import type`）触发模块求值，
 * 再对确实存在的运行期常量做最小断言。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MediaFormatError } from '../../../../src/contracts/errors/mediaFormatError.ts';
import { WORKFLOW_STEP_STATUSES } from '../../../../src/contracts/ports/autonomy/workflowStepStatus.ts';
import '../../../../src/contracts/ports/model/modelAdapterId/modelAdapterId.ts';
import { PLUGIN_WORKER_PROTOCOL_VERSION } from '../../../../src/contracts/ports/plugin/pluginWorkerProtocol.ts';

test('contracts 类型/常量桶可求值，运行期常量形状不变', () => {
  assert.deepEqual(WORKFLOW_STEP_STATUSES, ['done', 'failed', 'skipped', 'blocked', 'cancelled']);
  assert.equal(PLUGIN_WORKER_PROTOCOL_VERSION, 1);
  const withOffset = new MediaFormatError('broken gif', 12);
  assert.equal(withOffset.code, 'MEDIA_FORMAT_ERROR');
  assert.equal(withOffset.offset, 12);
  const withoutOffset = new MediaFormatError('broken gif');
  assert.equal(withoutOffset.offset, undefined);
});
