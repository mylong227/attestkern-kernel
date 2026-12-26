import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';
import { WorkflowLayerPolicy } from '../../../../src/kernel/autonomy/workflowLayerPolicy.ts';
import { atomicFileWriter } from '../../../../src/kernel/util/concurrency/atomicFileWriter.ts';
import { SessionArchiveLayout } from '../../../../src/kernel/adapters/storage/sessionArchiveLayout.ts';

const sessionArchives = new SessionArchiveLayout();
import { WorkspaceGuard } from '../../../../src/kernel/util/workspaceGuard.ts';
import { ProcessPlatform, TempWorkspace } from '../../wave4/sandbox/sandboxTestKit.ts';

const temp = new TempWorkspace();
afterEach(() => temp.cleanup());

test.each(['win32', 'darwin', 'linux'] as const)('按 %s 目录规则同步创建和异步替换同一会话文件', async (platform) => {
  const root = temp.create('session');
  const restore = ProcessPlatform.override(platform);
  try {
    const path = sessionArchives.mainFileOf(root, 'Alpha');
    atomicFileWriter.writeSync(path, 'first\n', { durable: true });
    assert.equal(readFileSync(path, 'utf8'), 'first\n');
    assert.equal(sessionArchives.mainFileOf(root, 'Alpha'), path);
    await atomicFileWriter.write(path, 'second\n', { durable: true });
    assert.equal(readFileSync(path, 'utf8'), 'second\n');
    assert.equal(readdirSync(root).length, 1);
  } finally { restore(); }
});

test.each(['win32', 'linux'] as const)('按 %s 大小写规则核对工作区归属和并行写集', (platform) => {
  const root = temp.create('case');
  const restore = ProcessPlatform.override(platform);
  try {
    const guard = new WorkspaceGuard(root, (path) => path === root ? root : path.toUpperCase());
    assert.equal(guard.isInside('file.txt'), platform === 'win32');
    const sibling = new WorkspaceGuard(root, (path) => path === root ? root : join(root + '-other', 'file.txt'));
    assert.equal(sibling.isInside('file.txt'), false);
    const writers = ['build/Report', 'BUILD\\report/detail'].map((path, index) => ({
      id: String(index), prompt: 'write', tools: ['write_file'], writes: [path],
    }));
    assert.equal(WorkflowLayerPolicy.shouldSerialize(writers), platform === 'win32');
  } finally { restore(); }
});
