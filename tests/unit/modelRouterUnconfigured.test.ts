/**
 * modelRouter 条目凭据解析与「未配置占位」fail-soft（2026-11-27 真机故障回归）。
 *
 * 现场：用户用 providerKeys 配好了 deepseek，路由条目写 `{model:'deepseek-flash', adapter:'openai'}`，
 * 内核只认 `OPENAI_API_KEY` ⇒ 常驻服务启动期直接 fail-closed，应用弹「启动失败」并退出，
 * 用户连设置页都进不去。本文件钉住三件事：
 * 1. 缺凭据且宿主未提供占位工厂时，错误必须**可行动**（点名 provider / apiKey / 环境变量三条出路）；
 * 2. 宿主提供占位工厂时，装配成功、占位端口只在真正生成时报错（fail-soft）；
 * 3. 条目级 `baseUrl` / `apiKey` / `provider` 能覆盖适配器兜底（凭据不再只能来自环境变量）。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';

import type { UnconfiguredModelInfo } from '../../src/contracts/ports/config/unconfiguredModelInfo.ts';
import type { ModelPort } from '../../src/contracts/ports/model/model.ts';
import { ConfigBuilder } from '../../src/kernel/config/configBuilder.ts';
import { ConfigError } from '../../src/kernel/config/configError.ts';

const builder = new ConfigBuilder();

/** 构造一个「生成即失败」的占位端口（等价于应用侧的 UnconfiguredModel）。 */
const placeholderOf = (info: UnconfiguredModelInfo): ModelPort => ({
  name: `${info.adapter}:unconfigured`,
  generate: async () => {
    throw new ConfigError(`缺少 ${info.model} 的凭据（${info.apiKeyEnv ?? '未声明'}）`);
  },
});

const ORIGINAL_ENV: Record<string, string | undefined> = {
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
};

afterEach(() => {
  for (const [name, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test('缺凭据 + 无占位工厂：抛可行动 ConfigError（点名 provider/apiKey/环境变量）', () => {
  delete process.env.OPENAI_API_KEY;
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'by-role',
        entries: [{ model: 'deepseek-flash', adapter: 'openai' }],
      }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /缺少凭据/u.test(error.message) &&
      /provider/u.test(error.message) &&
      /OPENAI_API_KEY/u.test(error.message),
  );
});

test('缺凭据 + 占位工厂：装配成功，占位只在生成时报错（启动不再被卡死）', async () => {
  delete process.env.OPENAI_API_KEY;
  const seen: UnconfiguredModelInfo[] = [];
  const router = builder.buildRouter(
    {
      strategy: 'by-role',
      entries: [{ model: 'deepseek-flash', adapter: 'openai' }],
    },
    (info) => {
      seen.push(info);
      return placeholderOf(info);
    },
  );
  assert.equal(router.name, 'model-router');
  assert.deepEqual(seen, [
    { adapter: 'openai', model: 'deepseek-flash', apiKeyEnv: 'OPENAI_API_KEY' },
  ]);
  await assert.rejects(
    router.generate({ messages: [{ role: 'user', content: 'hi' }], tools: [] }),
    /缺少 deepseek-flash 的凭据/u,
  );
});

test('条目显式 apiKey + baseUrl：不再查环境变量，直接装配', () => {
  delete process.env.OPENAI_API_KEY;
  const router = builder.buildRouter({
    strategy: 'by-role',
    entries: [
      {
        model: 'deepseek-flash',
        adapter: 'openai',
        baseUrl: 'https://api.deepseek.com',
        apiKey: 'sk-test',
      },
    ],
  });
  assert.equal(router.name, 'model-router');
});

test('条目 provider：端点随厂商预设走，凭据仍可由 apiKey 物化', () => {
  delete process.env.OPENAI_API_KEY;
  const router = builder.buildRouter({
    strategy: 'by-role',
    entries: [{ model: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-test' }],
  });
  assert.equal(router.name, 'model-router');
});

test('provider 拼错：装配期就点名（不静默落到适配器兜底）', () => {
  delete process.env.OPENAI_API_KEY;
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'by-role',
        entries: [{ model: 'm', provider: 'not-a-provider', apiKey: 'sk-test' }],
      }),
    /provider "not-a-provider" 未在厂商预设目录中登记/u,
  );
});

test('环境变量仍可作为凭据来源（历史行为零回归）', () => {
  process.env.OPENAI_API_KEY = 'sk-env';
  const router = builder.buildRouter({
    strategy: 'by-role',
    entries: [{ model: 'gpt-4o-mini', adapter: 'openai' }],
  });
  assert.equal(router.name, 'model-router');
});

test('配置校验：条目 model 为空 / baseUrl 非 http(s) 当场拒绝', () => {
  assert.throws(
    () =>
      ConfigError.validateModelRouter({
        modelRouter: { strategy: 'by-role', entries: [{ model: '  ' }] },
      } as never),
    /modelRouter\.entries\[0\]\.model 必须是非空字符串/u,
  );
  assert.throws(
    () =>
      ConfigError.validateModelRouter({
        modelRouter: {
          strategy: 'by-role',
          entries: [{ model: 'm', baseUrl: 'api.example.com' }],
        },
      } as never),
    /modelRouter\.entries\[0\]\.baseUrl 必须是 http\(s\) 地址/u,
  );
});
