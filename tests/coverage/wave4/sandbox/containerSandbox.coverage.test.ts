/**
 * `ContainerSandbox` 覆盖率补测（wave4 / sandbox）。
 *
 * **不执行 docker/podman**：`spawnSync`（守护进程探测）被进程内桩替换，可用性另有
 * `available` 注入缝；`wrapCommand` 只产出命令文本。宿主 PATH 只指向本用例新建的临时目录，
 * 因此「PATH 上有 docker / podman / 都没有」三态可确定性复现。
 *
 * 平台不可达：真实容器内隔离效果（`--read-only`、`--cap-drop ALL`、`--network none` 的
 * 内核语义）需要 Docker 守护进程与 Linux 内核，本机不执行；注入缝是 `available` 覆写 +
 * `spawnSync` 桩 + 返回的命令文本。
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

const child = vi.hoisted(() => ({ spawnSync: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawnSync: child.spawnSync };
});

import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import { ContainerSandbox } from '../../../../src/kernel/adapters/sandbox/containerSandbox.ts';
import { EnvOverrides, ProcessPlatform, TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();
const env = new EnvOverrides();

afterEach(() => {
  child.spawnSync.mockReset();
  env.restore();
  workspaces.cleanup();
});

const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });
const unknownAction = { kind: 'network', target: 'x' } as unknown as SandboxAction;

test('构造：pidsLimit 必须正整数；内存/网络/镜像默认值进入命令', () => {
  const workspace = workspaces.create('container-defaults');
  for (const pidsLimit of [0, -1, 1.5]) {
    assert.throws(
      () => new ContainerSandbox({ workspaceRoot: workspace, pidsLimit, available: true }),
      /pidsLimit 必须为正整数/u,
    );
  }
  const sandbox = new ContainerSandbox({ workspaceRoot: workspace, available: true });
  assert.equal(sandbox.name, 'container');
  const wrapped = sandbox.wrapCommand('echo hi', workspace, 'linux');
  assert.ok(wrapped.includes('--network none'));
  assert.ok(wrapped.includes('--memory 512m'));
  assert.ok(wrapped.includes('--pids-limit 256'));
  assert.ok(wrapped.includes('node:22-alpine'));
});

test('构造：user 只接受数字 UID[:GID]；设置后追加 --user 与 HOME', () => {
  const workspace = workspaces.create('container-user');
  for (const user of ['runner', '1001:group', '1001 --privileged', '']) {
    assert.throws(
      () => new ContainerSandbox({ workspaceRoot: workspace, user, available: true }),
      /numeric UID/u,
    );
  }
  const withUser = new ContainerSandbox({
    workspaceRoot: workspace,
    user: '1001:1002',
    available: true,
  });
  const wrapped = withUser.wrapCommand('id', workspace, 'linux');
  assert.ok(wrapped.includes('--user 1001:1002 --env HOME=/tmp'));
  const withoutUser = new ContainerSandbox({ workspaceRoot: workspace, available: true });
  assert.equal(withoutUser.wrapCommand('id', workspace, 'linux').includes('--user'), false);
});

test('构造：readOnlyFiles 生成 --mount，非法源/目标直接拒绝', () => {
  const workspace = workspaces.create('container-mounts');
  const source = workspaces.file(workspace, 'ca.pem', 'pem');
  const sandbox = new ContainerSandbox({
    workspaceRoot: workspace,
    available: true,
    readOnlyFiles: new Map([[source, '/ca.pem']]),
  });
  const wrapped = sandbox.wrapCommand('ls', workspace, 'linux');
  assert.ok(wrapped.includes(`source=${source}`), wrapped);
  assert.ok(wrapped.includes('target=/ca.pem,readonly'), wrapped);
  assert.ok(wrapped.includes('--mount'), wrapped);
  for (const badTarget of ['etc/ssl', '/workspace', '/etc/ssl/', '/etc/ssl x']) {
    assert.throws(
      () =>
        new ContainerSandbox({
          workspaceRoot: workspace,
          available: true,
          readOnlyFiles: new Map([[source, badTarget]]),
        }),
      /只读文件挂载路径不合法/u,
      `目标 ${badTarget} 应被拒`,
    );
  }
  for (const badSource of [`${source},x`, `${source}\nx`]) {
    assert.throws(
      () =>
        new ContainerSandbox({
          workspaceRoot: workspace,
          available: true,
          readOnlyFiles: new Map([[badSource, '/etc/ca.pem']]),
        }),
      /只读文件挂载路径不合法/u,
    );
  }
});

test('available：注入覆写优先（true/false），不 spawn', () => {
  const workspace = workspaces.create('container-override');
  assert.equal(new ContainerSandbox({ workspaceRoot: workspace, available: true }).available(), true);
  assert.equal(
    new ContainerSandbox({ workspaceRoot: workspace, available: false }).available(),
    false,
  );
  assert.equal(child.spawnSync.mock.calls.length, 0);
});

test('available：真实探测 status=0 才可用，结果进程内缓存（只 spawn 一次）', () => {
  const workspace = workspaces.create('container-probe-ok');
  child.spawnSync.mockReturnValue({ status: 0 });
  const sandbox = new ContainerSandbox({ workspaceRoot: workspace, dockerBin: 'docker' });
  assert.equal(sandbox.available(), true);
  assert.equal(sandbox.available(), true);
  assert.equal(child.spawnSync.mock.calls.length, 1);
  assert.deepEqual(child.spawnSync.mock.calls[0], [
    'docker',
    ['version', '--format', '{{.Server.Version}}'],
    { timeout: 3000, stdio: 'ignore', windowsHide: true },
  ]);
});

test('available：非零退出 / spawn error / 抛异常都视为不可用', () => {
  const workspace = workspaces.create('container-probe-fail');
  child.spawnSync.mockReturnValueOnce({ status: 1 });
  assert.equal(new ContainerSandbox({ workspaceRoot: workspace, dockerBin: 'docker' }).available(), false);
  child.spawnSync.mockReturnValueOnce({ status: 0, error: new Error('spawn failed') });
  assert.equal(new ContainerSandbox({ workspaceRoot: workspace, dockerBin: 'docker' }).available(), false);
  child.spawnSync.mockImplementationOnce(() => {
    throw new Error('EACCES');
  });
  assert.equal(new ContainerSandbox({ workspaceRoot: workspace, dockerBin: 'docker' }).available(), false);
});

test('check：运行时不可用 ⇒ 拒绝一切动作（os 类，绝不静默跑回宿主）', async () => {
  const workspace = workspaces.create('container-unavailable');
  const sandbox = new ContainerSandbox({ workspaceRoot: workspace, available: false });
  const decided = await sandbox.check(actionOf('command', 'ls'));
  assert.equal(decided.allowed, false);
  assert.equal(decided.category, 'os');
  assert.match(String(decided.reason), /fail-closed/u);
  assert.match(String(decided.reason), /Docker Desktop/u);
});

test('check：命令放行并说明网络/只读根/挂载；断网缺省额外标注', async () => {
  const workspace = workspaces.create('container-command');
  const sandbox = new ContainerSandbox({ workspaceRoot: workspace, available: true, network: 'none' });
  const offline = await sandbox.check(actionOf('command', 'npm test'));
  assert.equal(offline.allowed, true);
  assert.match(String(offline.reason), /默认断网/u);
  const bridge = new ContainerSandbox({ workspaceRoot: workspace, available: true, network: 'bridge' });
  const online = await bridge.check(actionOf('command', 'npm test'));
  assert.equal(online.allowed, true);
  assert.match(String(online.reason), /网络模式 bridge/u);
  assert.equal(String(online.reason).includes('默认断网'), false);
  assert.match(String(online.reason), /根文件系统只读/u);
});

test('check：文件读写按 workspace 边界裁决；未知动作 other', async () => {
  const workspace = workspaces.create('container-paths');
  const sandbox = new ContainerSandbox({ workspaceRoot: workspace, available: true });
  assert.deepEqual(await sandbox.check(actionOf('file_read', join(workspace, 'a.txt'))), {
    allowed: true,
  });
  assert.deepEqual(await sandbox.check(actionOf('file_write', join(workspace, 'b.txt'))), {
    allowed: true,
  });
  const escape = await sandbox.check(actionOf('file_write', join(workspace, '..', 'outside.txt')));
  assert.equal(escape.allowed, false);
  assert.equal(escape.category, 'path');
  assert.match(String(escape.reason), /只挂载 workspace/u);
  assert.match(String(escape.reason), /file_write/u);
  const unknown = await sandbox.check(unknownAction);
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.category, 'other');
  assert.match(String(unknown.reason), /未知动作/u);
});

test('isInsideWorkspace / workdirFor：相对与绝对 cwd 都映射到 /workspace 内，越界抛错', () => {
  const workspace = workspaces.create('container-workdir');
  assert.equal(ContainerSandbox.isInsideWorkspace(workspace, join(workspace, 'sub')), true);
  assert.equal(ContainerSandbox.isInsideWorkspace(workspace, join(workspace, '..')), false);
  assert.equal(ContainerSandbox.isInsideWorkspace(workspace, 'sub'), true);
  assert.equal(ContainerSandbox.workdirFor(workspace, workspace), '/workspace');
  assert.equal(ContainerSandbox.workdirFor(workspace, 'sub'), '/workspace/sub');
  assert.equal(ContainerSandbox.workdirFor(workspace, join(workspace, 'a', 'b')), '/workspace/a/b');
  assert.throws(
    () => ContainerSandbox.workdirFor(workspace, join(workspace, '..')),
    /不在 workspace/u,
  );
});

test('wrapCommand：POSIX 宿主按需单引号，Windows 宿主命令原文走 base64 传输', () => {
  const workspace = workspaces.create('container-wrap');
  const posix = new ContainerSandbox({
    workspaceRoot: workspace,
    available: true,
    image: 'my image',
  }).wrapCommand(`echo "a b" && touch x`, workspace, 'linux');
  assert.ok(posix.includes(`'my image'`), posix);
  assert.ok(posix.includes(`'echo "a b" && touch x'`), posix);
  assert.ok(posix.includes('-w /workspace'));

  const command = `node -e "console.log('x')" && echo %PATH%`;
  const windows = new ContainerSandbox({
    workspaceRoot: workspace,
    available: true,
  }).wrapCommand(command, workspace, 'win32');
  const encoded = /"echo ([A-Za-z0-9+/=]+)\|base64 -d\|sh"/u.exec(windows);
  assert.ok(encoded !== null, windows);
  assert.equal(Buffer.from(encoded[1] as string, 'base64').toString('utf8'), command);
  assert.equal(windows.includes(command), false, '命令原文不得出现在宿主命令行');
});

test('wrapCommand：Windows 宿主上含空格的挂载参数按 argv 规则加引号', () => {
  const base = workspaces.create('container-wrap-space');
  const workspace = join(base, 'work space');
  mkdirSync(workspace);
  const wrapped = new ContainerSandbox({ workspaceRoot: workspace, available: true }).wrapCommand(
    'ls',
    workspace,
    'win32',
  );
  assert.ok(wrapped.includes(`-v "${workspace}:/workspace"`), wrapped);
});

test('镜像与运行时解析：环境变量优先，其次 PATH 上的 docker → podman → 兜底 docker', () => {
  const workspace = workspaces.create('container-resolve');
  const restorePlatform = ProcessPlatform.override('linux');
  try {
    env.set('ATTESTKERN_CONTAINER_IMAGE', '  custom:1  ');
    const custom = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(custom.wrapCommand('ls', workspace, 'linux').includes('  custom:1  '));

    env.set('ATTESTKERN_CONTAINER_IMAGE', '   ');
    const fallbackImage = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(fallbackImage.wrapCommand('ls', workspace, 'linux').includes('node:22-alpine'));

    const binDir = workspaces.create('container-path');
    env.set('PATH', binDir);
    env.set('ATTESTKERN_CONTAINER_BIN', '  ');
    const none = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(none.wrapCommand('ls', workspace, 'linux').includes('docker run'));

    writeFileSync(join(binDir, 'podman'), '');
    const podman = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(podman.wrapCommand('ls', workspace, 'linux').includes('podman run'));

    writeFileSync(join(binDir, 'docker'), '');
    const docker = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(docker.wrapCommand('ls', workspace, 'linux').includes('docker run'));

    env.set('ATTESTKERN_CONTAINER_BIN', 'nerdctl');
    const configured = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(configured.wrapCommand('ls', workspace, 'linux').includes('nerdctl run'));

    env.set('ATTESTKERN_CONTAINER_BIN', undefined);
    env.set('PATH', `${binDir}${process.platform === 'win32' ? ';' : ':'}`);
    const trailingSeparator = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(trailingSeparator.wrapCommand('ls', workspace, 'linux').includes('docker run'));
  } finally {
    restorePlatform();
  }
});

test('运行时解析：PATH 缺失时按空目录表处理，兜底 docker', () => {
  const workspace = workspaces.create('container-no-path');
  env.set('PATH', undefined);
  env.set('ATTESTKERN_CONTAINER_BIN', undefined);
  const sandbox = new ContainerSandbox({ workspaceRoot: workspace, available: true });
  assert.ok(sandbox.wrapCommand('ls', workspace, 'linux').includes('docker run'));
});

test('运行时解析：Windows 后缀表能命中 podman.cmd，不回落 docker', () => {
  const workspace = workspaces.create('container-win-suffix');
  const binDir = workspaces.create('container-win-bin');
  writeFileSync(join(binDir, 'podman.cmd'), '');
  env.set('PATH', binDir);
  env.set('ATTESTKERN_CONTAINER_BIN', undefined);
  const restorePlatform = ProcessPlatform.override('win32');
  try {
    const sandbox = new ContainerSandbox({ workspaceRoot: workspace, available: true });
    assert.ok(sandbox.wrapCommand('ls', workspace, 'win32').includes('podman run'));
  } finally {
    restorePlatform();
  }
});
