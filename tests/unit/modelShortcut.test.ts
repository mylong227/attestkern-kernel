/**
 * M115 厂商一键接线的回归（R20 好用收口轮）。
 *
 * 被改的形态：`AttestKernel.create({ model })` 只收 `ModelPort` 实例——嵌入者要自己
 * new 适配器、自己解析 baseUrl 与 env 凭据（接入摩擦 = 外部采用的瓶颈）。现接受
 * **字符串快捷**：`'厂商id'` / `'厂商id:模型名'`，解析链全部复用既有单一真源
 * （`defaults/providers.json` 预设 + 注入的 `ModelAdapterRegistry` 构造表 + env `<厂商id大写>_API_KEY`）。
 *
 * 本测试钉住六件事（判据 `m115-model-shortcut`）：
 * ① 预设快捷解析出正确适配器（name = 预设缺省模型、baseUrl 同源——不硬编码预设数据）；
 * ② 模型覆盖 `'厂商id:模型名'` 生效（含模型名本身带冒号的 ollama 形态——按第一个冒号切分）；
 * ③ 需钥厂商缺 env **fail-closed 且点名环境变量**；免钥厂商（ollama）零凭据可用；
 * ④ 未知厂商报错**列出可用 id**；空串报格式指引；
 * ⑤ `providerPresets` 覆盖与配置文件同语义（同 id 整条替换）；
 * ⑥ 装配器接线：`AttestKernel.create({ model: 'ollama' })` 端到端拿到解析后的端口。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelShortcutResolver } from '../../src/kernel/bootstrap/modelShortcut/modelShortcutResolver.ts';
import { providerPresets } from '../../src/kernel/config/providerPresets.ts';
import { OpenAiCompatibleModel } from '../../src/kernel/adapters/model/openAiCompatibleModel.ts';
import { AnthropicModel } from '../../src/kernel/adapters/model/anthropicModel.ts';
import { ModelCapabilityGate } from '../../src/kernel/adapters/model/capability/modelCapabilityGate.ts';
import { AttestKernel } from '../../src/kernel/bootstrap/attestKernel.ts';

/** 保存测试改动的 env（afterEach 逐项还原，不污染并行用例）。 */
const envBackup = new Map<string, string | undefined>();

/** 设置/清除一个 env 并登记还原动作。 */
const setEnv = (name: string, value: string | undefined): void => {
  envBackup.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

afterEach(() => {
  for (const [name, value] of envBackup) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  envBackup.clear();
});

test('m115-model-shortcut: 预设快捷解析出正确适配器（name 与预设缺省模型同源）', () => {
  setEnv('OPENAI_API_KEY', 'test-key');
  const preset = providerPresets.byId('openai');
  assert.ok(preset !== undefined);
  const port = ModelShortcutResolver.resolve('openai');
  assert.ok(port instanceof ModelCapabilityGate);
  assert.ok(port.adapter instanceof OpenAiCompatibleModel);
  assert.equal(port.name, preset.defaultModel);
});

test('m115-model-shortcut: 模型覆盖生效（含模型名带冒号的形态——按第一个冒号切分）', () => {
  const overridden = ModelShortcutResolver.resolve('ollama:qwen3:4b');
  assert.equal(overridden.name, 'qwen3:4b');
  const preset = providerPresets.byId('anthropic');
  assert.ok(preset !== undefined);
  setEnv('ANTHROPIC_API_KEY', 'test-key');
  const anthropic = ModelShortcutResolver.resolve(`anthropic:${preset.models[0] ?? 'claude-sonnet-4-20250514'}`);
  assert.ok(anthropic instanceof ModelCapabilityGate);
  assert.ok(anthropic.adapter instanceof AnthropicModel);
  assert.equal(anthropic.name, preset.models[0]);
});

test('m115-model-shortcut: 需钥厂商缺 env fail-closed 且点名环境变量；免钥厂商零凭据可用', () => {
  setEnv('DEEPSEEK_API_KEY', undefined);
  assert.throws(() => ModelShortcutResolver.resolve('deepseek'), (error: Error) => {
    return error.message.includes('DEEPSEEK_API_KEY') && error.message.includes('deepseek');
  });
  const local = ModelShortcutResolver.resolve('ollama');
  assert.ok(local.name.length > 0);
});

test('m115-model-shortcut: 未知厂商列出可用 id；空串给格式指引', () => {
  assert.throws(() => ModelShortcutResolver.resolve('not-a-vendor'), (error: Error) => {
    return error.message.includes('not-a-vendor') && error.message.includes('deepseek') && error.message.includes('ollama');
  });
  assert.throws(() => ModelShortcutResolver.resolve(''), (error: Error) => {
    return error.message.includes('厂商id');
  });
});

test('m115-model-shortcut: providerPresets 覆盖同 id 整条替换（与 attestkern.json 同语义）', () => {
  const overrides = [
    {
      id: 'openai',
      label: '自建网关',
      adapter: 'openai' as const,
      baseUrl: 'https://gateway.example.test/v1',
      defaultModel: 'gateway-model',
      needsKey: false,
      models: ['gateway-model'],
    },
  ];
  const port = ModelShortcutResolver.resolve('openai', overrides);
  assert.equal(port.name, 'gateway-model');
});

test('m115-model-shortcut: 装配器端到端——create({ model: "ollama" }) 拿到解析后的端口', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-shortcut-'));
  let kernel: AttestKernel | undefined;
  try {
    kernel = await AttestKernel.create({
      workspaceRoot,
      model: 'ollama',
      workbench: false,
      receipts: false,
      config: { effectJournal: false, auditRecords: false },
    });
    const preset = providerPresets.byId('ollama');
    assert.ok(preset !== undefined);
    assert.equal(kernel.model.name, preset.defaultModel);
  } finally {
    await kernel?.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
