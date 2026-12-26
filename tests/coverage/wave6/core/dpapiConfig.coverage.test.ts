/**
 * 覆盖补测（wave6 / DPAPI 配置路径）：`config/dpapiConfig.ts`——
 * 非 Windows 原样返回；Windows 下 open 只解密缺失明文字段、seal 只加密非空字段，
 * 解密失败转可行动配置错误；不触碰真实 DPAPI/PowerShell（protect/unprotect 全桩）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { DpapiConfig } from '../../../../src/kernel/config/dpapiConfig.ts';
import { Dpapi } from '../../../../src/kernel/config/dpapi.ts';
import type { FileConfig } from '../../../../src/contracts/ports/config/fileConfig.ts';

const dpapi = new Dpapi();
const dpapiConfig = new DpapiConfig(() => dpapi);

test('DpapiConfig：非 Windows 下 open/seal 都原样返回（不假装已加密）', () => {
  const available = vi.spyOn(dpapi, 'available').mockReturnValue(false);
  try {
    const config = { apiKey: 'plain', providerKeys: { a: 'k' } } as unknown as FileConfig;
    assert.equal(dpapiConfig.open(config), config);
    assert.equal(dpapiConfig.seal(config), config);
  } finally {
    available.mockRestore();
  }
});

test('DpapiConfig.open：解密缺失明文字段；明文已在位时不覆盖；错误转配置错误', () => {
  const available = vi.spyOn(dpapi, 'available').mockReturnValue(true);
  const unprotect = vi.spyOn(dpapi, 'unprotect').mockImplementation((cipher: string) => `plain:${cipher}`);
  try {
    const opened = dpapiConfig.open({
      apiKeyDpapi: 'enc-api',
      providerKeysDpapi: { openai: 'enc-a', anthropic: 'enc-b' },
    } as unknown as FileConfig) as unknown as Record<string, unknown>;
    assert.equal(opened['apiKey'], 'plain:enc-api');
    assert.deepEqual(opened['providerKeys'], { openai: 'plain:enc-a', anthropic: 'plain:enc-b' });
    assert.equal(opened['apiKeyDpapi'], undefined);
    assert.equal(opened['providerKeysDpapi'], undefined);

    const preserved = dpapiConfig.open({
      apiKey: 'explicit',
      apiKeyDpapi: 'enc-api',
      providerKeys: { openai: 'explicit-key' },
      providerKeysDpapi: { openai: 'enc-a' },
    } as unknown as FileConfig) as unknown as Record<string, unknown>;
    assert.equal(preserved['apiKey'], 'explicit');
    assert.deepEqual(preserved['providerKeys'], { openai: 'explicit-key' });

    unprotect.mockImplementation(() => {
      throw new Error('另一用户');
    });
    assert.throws(
      () => dpapiConfig.open({ apiKeyDpapi: 'enc-api' } as unknown as FileConfig),
      /解密失败.*另一用户|apiKeyDpapi 解密失败/u,
    );
  } finally {
    unprotect.mockRestore();
    available.mockRestore();
  }
});

test('DpapiConfig.seal：仅加密非空凭据；空 apiKey/空 providerKeys 不产生密文字段', () => {
  const available = vi.spyOn(dpapi, 'available').mockReturnValue(true);
  const protect = vi.spyOn(dpapi, 'protect').mockImplementation((plain: string) => `enc:${plain}`);
  try {
    const sealed = dpapiConfig.seal({
      apiKey: 'secret',
      providerKeys: { openai: 'k1', anthropic: 'k2' },
    } as unknown as FileConfig) as unknown as Record<string, unknown>;
    assert.equal(sealed['apiKey'], undefined);
    assert.equal(sealed['apiKeyDpapi'], 'enc:secret');
    assert.deepEqual(sealed['providerKeysDpapi'], { openai: 'enc:k1', anthropic: 'enc:k2' });
    assert.equal(sealed['providerKeys'], undefined);

    const empty = dpapiConfig.seal({ apiKey: '', providerKeys: {} } as unknown as FileConfig) as unknown as Record<string, unknown>;
    assert.equal(empty['apiKey'], '');
    assert.deepEqual(empty['providerKeys'], {});
    assert.equal(empty['apiKeyDpapi'], undefined);
    assert.equal(empty['providerKeysDpapi'], undefined);
  } finally {
    protect.mockRestore();
    available.mockRestore();
  }
});
