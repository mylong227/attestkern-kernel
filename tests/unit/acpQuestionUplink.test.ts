import assert from 'node:assert/strict';
import { describe, expect, test } from 'vitest';

import { AcpQuestionUplink } from '../../src/protocols/acp/acpQuestionUplink.ts';
import type { AcpQuestionUplinkDeps } from '../../src/protocols/acp/acpQuestionUplink.ts';

/** 无请求原语的桩：R17 判据只在能力门就抛，不应触达任何上行。 */
const stubDeps = (supportsElicitationForm: boolean): AcpQuestionUplinkDeps => ({
  timeoutMs: 1_000,
  supportsElicitationForm,
  allocateId: () => 1,
  sendRequest: () => {
    throw new Error('不应触达权限上行');
  },
  sendElicitation: () => {
    throw new Error('不应触达 elicitation 上行');
  },
  registerPending: () => {
    throw new Error('不应登记 pending');
  },
  registerElicitationPending: () => {
    throw new Error('不应登记 elicitation pending');
  },
  trackPermission: () => undefined,
  untrackPermission: () => undefined,
});

describe('AcpQuestionUplink：能力门（R17 E8）', () => {
  test('无 elicitation 能力 + 多选题 ⇒ 显式抛错（不再静默空选择）', async () => {
    const uplink = new AcpQuestionUplink(stubDeps(false));
    await expect(
      uplink.responder().ask([
        {
          id: 'q1',
          question: '要启用哪些选项？',
          multiSelect: true,
          options: [
            { label: 'a', description: 'a' },
            { label: 'b', description: 'b' },
          ],
        },
      ]),
    ).rejects.toThrow(/elicitation/);
  });

  test('无 elicitation 能力 + 开放题 ⇒ 显式抛错', async () => {
    const uplink = new AcpQuestionUplink(stubDeps(false));
    await expect(
      uplink.responder().ask([{ id: 'q2', question: '补充说明？', options: [] }]),
    ).rejects.toThrow(/elicitation/);
  });

  test('有 elicitation 能力 + 单选题 ⇒ 走权限上行（不抛错）', async () => {
    const sent: number[] = [];
    const deps = stubDeps(true);
    const uplink = new AcpQuestionUplink({
      ...deps,
      allocateId: () => 7,
      sendRequest: (id) => {
        sent.push(id);
      },
      registerPending: (_id, resolve) => {
        resolve({ outcome: 'selected', optionId: 'a' });
      },
    });
    const answers = await uplink.responder().ask([
      { id: 'q3', question: '选一个', options: [{ label: 'a', description: 'a' }] },
    ]);
    assert.equal(answers.length, 1);
    assert.deepEqual(answers[0]?.selected, ['a']);
    assert.deepEqual(sent, [7]);
  });
});
