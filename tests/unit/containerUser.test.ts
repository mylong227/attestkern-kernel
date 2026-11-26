import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ContainerSandbox } from '../../src/kernel/adapters/sandbox/containerSandbox.ts';

test('container identity preserves private bind ownership without adding DAC privileges', () => {
  const sandbox = new ContainerSandbox({ workspaceRoot: process.cwd(), dockerBin: 'docker', available: true, user: '1001:1002' });
  const command = sandbox.wrapCommand('node verify.mjs', process.cwd(), 'linux');
  assert.ok(command.includes('--user 1001:1002 --env HOME=/tmp'));
  assert.ok(command.includes('--cap-drop ALL'));
  assert.ok(command.includes('--read-only'));
  assert.ok(command.includes('--network none'));
  for (const user of ['runner', '1001:group', '1001 --privileged']) {
    assert.throws(() => new ContainerSandbox({ workspaceRoot: process.cwd(), user }), /numeric UID/u);
  }
});
