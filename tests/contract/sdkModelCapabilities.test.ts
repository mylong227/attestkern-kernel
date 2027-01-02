/**
 * SDK 能力清单暴露模型能力矩阵行（EX-01 步骤 3）：读取最近证据、不触发探测。
 * 已配置（declared）/ 受控测试通过 / 真实验证 / 不支持 / 未知各自独立，不被「已配置」冒充「已验证」。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AttestKernel } from '../../src/index.ts';

const PRESET = {
  id: 'probe', label: 'Probe', adapter: 'openai', baseUrl: 'http://127.0.0.1:1',
  defaultModel: 'probe-v1', needsKey: false, models: ['probe-v1'],
};

test('capabilities().modelCapabilities 按协议 / 端点 / 提供商 / 模型版本给出矩阵行，读取不联网', async () => {
  const original = globalThis.fetch;
  let network = 0;
  globalThis.fetch = (async () => { network += 1; return new Response('{}'); }) as typeof fetch;
  try {
    const kernel = await AttestKernel.create({ model: 'probe', integrations: { providerPresets: [PRESET] } });
    try {
      const first = kernel.capabilities();
      const second = kernel.capabilities();
      assert.equal(first.readiness?.model, 'configured-unprobed', '读取能力不触发探测，就绪状态不变');
      const rows = first.modelCapabilities;
      assert.equal(rows?.length, 1);
      assert.deepEqual(rows?.[0]?.key, { adapter: 'openai', endpoint: 'chat/completions', provider: 'probe', model: 'probe-v1' });
      const cells = rows?.[0]?.cells;
      assert.ok(cells);
      assert.equal(cells.tools.status, 'unknown', '快捷串只配置了模型，没有声明也没有验证工具调用');
      assert.equal(cells.cacheWrite.status, 'unsupported', '编解码器层已知不支持');
      assert.equal(cells.cacheRead.status, 'unknown');
      assert.match(cells.cacheRead.note ?? '', /编解码器层受控测试通过/u);
      assert.equal(cells.maxContext.status, 'unknown');
      // 任务入口给宿主的是脱离内核的副本：改动副本不影响下一次读取。
      (rows as unknown as unknown[]).push(rows[0]!);
      assert.deepEqual(second.modelCapabilities?.length, 1, '重复读取稳定，副本可变不影响内核');
    } finally {
      await kernel.close();
    }
    assert.equal(network, 0, '读取能力不得发起任何请求');
  } finally {
    globalThis.fetch = original;
  }
});

test('默认演示模型与宿主直接注入的 ModelPort 没有可识别的模型版本，字段缺省', async () => {
  const kernel = await AttestKernel.create('mock');
  try {
    const capabilities = kernel.capabilities();
    assert.equal(capabilities.readiness?.model, 'mock');
    assert.equal(capabilities.modelCapabilities, undefined);
  } finally {
    await kernel.close();
  }
});

test('任务按所需能力检查：所有候选都已知不支持时在入场处拒绝，说明模型 / 缺项 / 修复，不发起请求', async () => {
  const original = globalThis.fetch;
  let network = 0;
  globalThis.fetch = (async () => { network += 1; return new Response('{}'); }) as typeof fetch;
  try {
    // Responses 端点的编解码器不投影图像附件（此前只记告警后静默丢图）。
    const kernel = await AttestKernel.create({
      model: 'vision-less',
      integrations: { providerPresets: [{ ...PRESET, id: 'vision-less', adapter: 'responses', defaultModel: 'vl-1', models: ['vl-1'] }] },
    });
    try {
      // 入场拒绝（没有回合、没有请求、没有副作用），不是回合失败：宿主拿到完整说明与下一步动作。
      await assert.rejects(kernel.runTask('看图', { images: [{ data: 'AAA', mediaType: 'image/png' }] }), (error: unknown) => {
        const detail = error as { code?: unknown; nextAction?: unknown; partial?: unknown; message?: string };
        assert.equal(detail.code, 'NOT_SUPPORTED');
        assert.equal(detail.nextAction, 'check_configuration');
        assert.equal(detail.partial, undefined, '缺能力不得进入回合');
        assert.match(detail.message ?? '', /已配置的模型都无法承担该任务：模型 "vl-1"（responses \/ responses，提供商 vision-less）/u);
        assert.match(detail.message ?? '', /缺少必需能力：images（去掉图像附件/u);
        return true;
      });
      assert.equal(network, 0, '缺能力不得发出请求');
      // 没有附件的任务不受影响（工具调用在编解码器层受控通过）；常驻运行时走流式，桩按 Responses 协议回 SSE。
      globalThis.fetch = (async () => {
        network += 1;
        return new Response([
          `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'ok' })}`,
          `data: ${JSON.stringify({ type: 'response.completed', response: {
            id: 'resp_1', status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          } })}`,
        ].join('\n\n') + '\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }) as typeof fetch;
      const plain = await kernel.runTask('你好');
      assert.equal(plain.status, 'completed', JSON.stringify({ status: plain.status, reasons: plain.reasons, error: plain.error }));
      assert.equal(network, 1);
    } finally {
      await kernel.close();
    }
  } finally {
    globalThis.fetch = original;
  }
});
