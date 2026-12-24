import assert from 'node:assert/strict';
import { test } from 'vitest';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../src/contracts/ports/config/envName.ts';
import { BrowserNavigationGuard } from '../../../src/kernel/adapters/browser/browserNavigationGuard.ts';
import { ShellCommandPolicy } from '../../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import { LinuxLandlockSandbox } from '../../../src/kernel/adapters/sandbox/linuxLandlockSandbox.ts';
import { GoalChecker } from '../../../src/kernel/autonomy/goalChecker.ts';
import { ReasoningBudget } from '../../../src/kernel/core/api/tokens.ts';
import { SandboxManager } from '../../../src/kernel/adapters/sandbox/sandboxManager.ts';
import { ModelRequestGuard } from '../../../src/kernel/adapters/model/modelRequestGuard.ts';
import { SsrfGuard } from '../../../src/kernel/security/ssrfGuard.ts';

test('Shell 按创建时的网络名单限制带外命令，空名单也算已配置', () => {
  const first = KernelEnv.withSnapshot({ [ENV.networkAllow]: '' }, () => new ShellCommandPolicy());
  const second = KernelEnv.withSnapshot({}, () => new ShellCommandPolicy());
  KernelEnv.withSnapshot({}, () => assert.match(first.decide('curl example.org') ?? '', /带外网络/));
  KernelEnv.withSnapshot({ [ENV.networkAllow]: '*' }, () => assert.equal(second.decide('curl example.org'), undefined));
});

test('导航与子请求使用同一份出站规则，后续环境不能放宽端口限制', async () => {
  const env = { [ENV.egressAllowPorts]: '443' };
  const first = KernelEnv.withSnapshot(env, () => new BrowserNavigationGuard());
  env[ENV.egressAllowPorts] = '80';
  const second = KernelEnv.withSnapshot(env, () => new BrowserNavigationGuard());
  await KernelEnv.withSnapshot({}, async () => {
    const url = 'http://8.8.8.8/';
    assert.match(await first.denyReasonOf(url) ?? '', /端口/);
    assert.match(await first.denyReasonForRequest(url) ?? '', /端口/);
    assert.equal(await second.denyReasonOf(url), undefined);
    assert.match(await second.denyReasonOf('https://8.8.8.8/') ?? '', /端口/);
  });
});

test('Landlock 固定 helper 路径，显式 null 仍然拒绝执行', () => {
  const probe = { platform: 'linux', kernelRelease: '6.1.0', securityFsReadable: true, helperExecutable: true } as const;
  const [first, disabled] = KernelEnv.withSnapshot({ [LinuxLandlockSandbox.HELPER_ENV]: '/one' }, () => [
    new LinuxLandlockSandbox('.', probe),
    new LinuxLandlockSandbox('.', { ...probe, helperPath: null }),
  ] as const);
  KernelEnv.withSnapshot({ [LinuxLandlockSandbox.HELPER_ENV]: '/two' }, () => {
    assert.equal(first.probe().helperPath, '/one');
    assert.equal(disabled.probe().available, false);
  });
});

test('延后创建容器沙箱时保留各自的镜像和运行程序，不调用真实容器', () => {
  const manager = (id: string) => KernelEnv.withSnapshot({
    [ENV.containerImage]: `image-${id}`, [ENV.containerBin]: `runtime-${id}`,
  }, () => new SandboxManager(process.cwd()));
  const a = manager('one');
  const b = manager('two');
  KernelEnv.withSnapshot({ [ENV.containerImage]: 'changed', [ENV.containerBin]: 'other' }, () => {
    for (const [host, id] of [[a, 'one'], [b, 'two']] as const) {
      const cmd = host.build('container').wrapCommand?.('echo ok', process.cwd());
      assert.ok(cmd);
      assert.ok(cmd.includes(`runtime-${id}`));
      assert.ok(cmd.includes(`image-${id}`));
    }
  });
});

test('实例守卫保留创建时的严格模式和模型超时，显式禁用超时优先', () => {
  const create = (strict: string, timeout: string) => KernelEnv.withSnapshot({
    [ENV.ssrfStrict]: strict, [ENV.modelRequestTimeoutMs]: timeout,
  }, () => ({ guard: new SsrfGuard(), model: new ModelRequestGuard(), off: new ModelRequestGuard(0) }));
  const first = create('1', '3000');
  const second = create('0', '7000');
  KernelEnv.withSnapshot({}, () => {
    assert.equal(first.guard.defaultOptions().allowPrivate, false);
    assert.equal(second.guard.defaultOptions().allowPrivate, true);
    assert.equal(first.model.timeoutMs, 3000);
    assert.equal(second.model.timeoutMs, 7000);
    assert.equal(second.off.timeoutMs, 0);
  });
});

test('辅助模型保留各自宿主的推理档位', async () => {
  const efforts: (string | undefined)[] = [];
  const create = (policy: string) => KernelEnv.withSnapshot({ [ReasoningBudget.ENV]: policy }, () =>
    new GoalChecker({ name: 'probe', async generate(request) {
      efforts.push(request.reasoningEffort);
      return { text: 'YES' };
    } }),
  );
  const off = create('off');
  const balanced = create('balanced');
  await KernelEnv.withSnapshot({}, () => off.check('goal', 'done'));
  await KernelEnv.withSnapshot({ [ReasoningBudget.ENV]: 'off' }, () => balanced.check('goal', 'done'));
  assert.deepEqual(efforts, [undefined, 'low']);
});
