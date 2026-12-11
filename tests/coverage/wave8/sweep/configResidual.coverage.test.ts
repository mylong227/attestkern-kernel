/**
 * wave8 / cov-ab 清扫 · 配置长尾一批（临时目录 `attestkern-cov-ab-`，IO 故障用模块级注入）：
 *
 * - `ConfigFileCodec.flatten`：段必须是对象 / 未知键 / 新旧写法混用三类 fail-closed；
 * - `MediaConfigResolver`：配置缺省时读环境变量并收敛区间（非法值回落默认）；
 * - `ConfigFactory.build`：字符串形态的 `promptInjectionGuard` 经模式解析器归一；
 * - `ConfigFile`：chmod 失败不阻断保存、realpath 失败回退 resolve、补丁目录不可读静默跳过。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { ConfigFileCodec } from '../../../../src/kernel/config/configFileCodec.ts';
import { MediaConfigResolver } from '../../../../src/kernel/config/mediaConfigResolver.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-ab-config-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigFileCodec：配置段必须是对象，未知键与新旧混用一律拒绝', () => {
  assert.throws(() => ConfigFileCodec.flatten({ storage: 'nope' }, 'x.json'), /必须是对象/u);
  assert.throws(() => ConfigFileCodec.flatten({ nope: 1 }, 'x.json'), /未知配置键/u);
  assert.throws(
    () => ConfigFileCodec.flatten({ model: { model: 'm' }, maxSteps: 3 }, 'x.json'),
    /不能混用/u,
  );
});

test('ConfigFileCodec：未知段内键同样 fail-closed', () => {
  assert.throws(
    () => ConfigFileCodec.flatten({ model: { nope: 1 } }, 'x.json'),
    /未知键/u,
  );
});

test('MediaConfigResolver：配置缺省时读环境变量，非法值回落默认并收敛区间', () => {
  const resolved = MediaConfigResolver.resolve(undefined, {
    ATTESTKERN_MEDIA_MAX_FRAMES: '4',
    ATTESTKERN_MEDIA_MAX_DIMENSION: 'not-a-number',
    ATTESTKERN_MEDIA_TIMEOUT_MS: '5000000',
  });
  assert.equal(resolved.maxFrames, 4);
  assert.equal(resolved.maxDimension, 1024, '非法环境变量回落默认');
  assert.equal(resolved.timeoutMs, 600_000, '超上限收敛到区间边界');
  assert.equal(resolved.jpegQuality, 4);
});

test('MediaConfigResolver：显式配置优先于环境变量', () => {
  const resolved = MediaConfigResolver.resolve(
    { maxFrames: 6 },
    { ATTESTKERN_MEDIA_MAX_FRAMES: '4' },
  );
  assert.equal(resolved.maxFrames, 6);
});

test('ConfigFactory.build：字符串形态的注入护栏配置被解析为运行模式', () => {
  const workspace = makeTempDir();
  const model = {
    name: 'stub-model',
    generate: async (): Promise<{ readonly text: string }> => ({ text: '' }),
  };
  const built = ConfigFactory.build({
    promptInjectionGuard: 'enforce',
    workspaceRoot: workspace,
    maxSteps: 1,
    storage: new MemoryStorage(),
    model: model as never,
    modelRetry: false,
    modelCircuitBreaker: false,
  });
  assert.notEqual(built.promptInjectionGuard, undefined);
});

test('ConfigFile：chmod / realpath / 补丁目录读失败三条降级路径', async () => {
  vi.resetModules();
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      chmodSync: (): void => {
        throw new Error('EPERM: chmod not supported');
      },
      realpathSync: Object.assign(
        (): never => {
          throw new Error('ENOENT: realpath failed');
        },
        {
          native: (): never => {
            throw new Error('ENOENT: realpath failed');
          },
        },
      ),
      readdirSync: (path: unknown, options?: unknown): unknown => {
        if (String(path).endsWith('bundle-patches')) {
          throw new Error('EACCES: readdir denied');
        }
        return (actual['readdirSync'] as (p: unknown, o?: unknown) => unknown)(path, options);
      },
    };
  });
  try {
    const module = await import('../../../../src/kernel/config/configFile.ts');
    const workspace = makeTempDir();
    mkdirSync(join(workspace, 'profiles'), { recursive: true });
    writeFileSync(join(workspace, 'profiles', 'p.json'), '{}', 'utf8');
    mkdirSync(join(workspace, '.attestkern', 'bundle-patches'), { recursive: true });
    const loader = new module.ConfigFile();
    const layered = loader.loadLayered({
      workspace,
      profile: 'p',
      userHomedir: join(workspace, 'home'),
    });
    assert.equal(typeof layered, 'object');

    const target = join(workspace, 'out.json');
    loader.save(target, { model: 'demo' });
    assert.match(readFileSync(target, 'utf8'), /"model"/u);
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});



