/**
 * 子代理父子树判据（alpha.21）：父子/调用映射、单父上限、FIFO 淘汰。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SubagentTree } from '../../src/kernel/subagent/subagentTree.ts';

test('alpha.21：link 记录父子与调用映射，childrenOf/childOfCall 可查', () => {
  const tree = new SubagentTree();
  tree.link('sess_parent', 'sess_child_1', 'call_1');
  tree.link('sess_parent', 'sess_child_2', 'call_2');
  assert.deepEqual(tree.childrenOf('sess_parent'), ['sess_child_1', 'sess_child_2']);
  assert.equal(tree.childOfCall('call_1'), 'sess_child_1');
  assert.equal(tree.childOfCall('call_2'), 'sess_child_2');
  assert.deepEqual(tree.childrenOf('sess_unknown'), []);
  assert.equal(tree.childOfCall('call_unknown'), undefined);
});

test('单父上限：超出后丢最旧（长时进程不得无界增长）', () => {
  const tree = new SubagentTree(3);
  for (const id of ['c1', 'c2', 'c3', 'c4']) tree.link('p', id);
  assert.deepEqual(tree.childrenOf('p'), ['c2', 'c3', 'c4']);
});

test('调用映射无 callId 时不记录（只记父子）', () => {
  const tree = new SubagentTree();
  tree.link('p', 'c');
  assert.deepEqual(tree.childrenOf('p'), ['c']);
  assert.equal(tree.childOfCall(''), undefined);
});
