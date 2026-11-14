#!/usr/bin/env node
/**
 * M74 无浏览器冒烟：宿主侧 SSE/Web 对接面的端到端证据。
 *
 * 覆盖：静态 UI → /api/config → POST /api/tasks → SSE（历史回放 + 直播）→
 * state 投影出现 pendingAsk → POST answers → 模型收尾 → 最终 state。
 *
 * 运行：`npm run web:sse:smoke`（= build + 本脚本；回环端口，无外部依赖）。
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { WebDemoHost } from '../examples/web/hostServer.mjs';

/** 断言失败即抛（CLI 退出码 1）。 */
class SmokeAssertion extends Error {}

class WebSseSmoke {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('WebSseSmoke 是纯静态类，禁止实例化');
  }

  /**
   * 运行冒烟。
   * @returns {Promise<{frames: number, types: string[], finalText: string}>} 观测结果。
   */
  static async run() {
    const host = new WebDemoHost({ port: 0 });
    const info = await host.listen();
    const controller = new AbortController();
    const observed = { frames: 0, types: new Set(), finalText: '' };
    try {
      const html = await (
        await WebSseSmoke.request(info.url, undefined, 'GET 静态 UI')
      ).text();
      WebSseSmoke.assert(html.includes('<title>'), '静态 UI 未正常返回');

      const config = await WebSseSmoke.getJson(new URL('/api/config', info.url));
      WebSseSmoke.assert(
        config.workbenchUrl === info.workbenchUrl,
        `config.workbenchUrl 不一致：${String(config.workbenchUrl)} vs ${info.workbenchUrl}`,
      );
      WebSseSmoke.assert(config.token === info.token, 'config.token 不一致');

      const created = await WebSseSmoke.postJson(new URL('/api/tasks', info.url), {
        prompt: '请先问我部署环境，然后汇报。',
      });
      WebSseSmoke.assert(
        typeof created.sessionId === 'string' && created.sessionId.startsWith('sess-web-'),
        'POST /api/tasks 未返回 sessionId',
      );

      const conflict = await WebSseSmoke.request(
        new URL('/api/tasks', info.url),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prompt: '并发任务' }),
        },
        'POST /api/tasks 并发探测',
      );
      WebSseSmoke.assert(conflict.status === 409, `并发任务应 409，实际 ${conflict.status}`);

      const eventsUrl =
        `${config.workbenchUrl}/api/sessions/${encodeURIComponent(created.sessionId)}/events` +
        `?token=${encodeURIComponent(config.token)}`;
      const stream = await WebSseSmoke.request(
        eventsUrl,
        {
          headers: { accept: 'text/event-stream' },
          signal: controller.signal,
        },
        'GET SSE 流',
      );
      WebSseSmoke.assert(stream.status === 200, `SSE 应 200，实际 ${stream.status}`);
      const reader = (async () => {
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          for await (const chunk of stream.body) {
            buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/gu, '\n');
            let boundary = buffer.indexOf('\n\n');
            while (boundary >= 0) {
              const frame = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              const type = /^event: (.+)$/mu.exec(frame)?.[1];
              if (type !== undefined) {
                observed.frames += 1;
                observed.types.add(type);
              }
              boundary = buffer.indexOf('\n\n');
            }
          }
        } catch (error) {
          if (error?.name !== 'AbortError') throw error;
        }
      })();

      const pending = await WebSseSmoke.waitForState(info, config, created.sessionId, (state) => state.pendingAsk !== undefined);
      const question = pending.pendingAsk.questions[0];
      WebSseSmoke.assert(question?.id === 'env', 'pendingAsk 未包含预期问题 env');
      await WebSseSmoke.postJson(
        new URL(
          `${config.workbenchUrl}/api/sessions/${encodeURIComponent(created.sessionId)}/answers` +
            `?token=${encodeURIComponent(config.token)}`,
          info.url,
        ),
        { answers: [{ id: question.id, selected: ['A（推荐）'] }] },
      );

      await host.waitForIdle();
      const finalState = await WebSseSmoke.waitForState(info, config, created.sessionId, (state) =>
        state.messages.some((message) => message.role === 'assistant' && String(message.content).includes('A')),
      );
      const finalAssistant = finalState.messages.filter((message) => message.role === 'assistant').at(-1);
      observed.finalText = String(finalAssistant?.content ?? '');
      WebSseSmoke.assert(
        finalState.messages.some((message) => message.kind === 'tool' && message.toolName === 'ask_user'),
        'state 投影缺少 ask_user 工具消息',
      );
      await sleep(120);
      controller.abort();
      await reader;

      WebSseSmoke.assert(observed.frames > 0, 'SSE 未收到任何帧');
      WebSseSmoke.assert(observed.types.has('user'), 'SSE 缺少 user 事件');
      WebSseSmoke.assert(observed.types.has('assistant'), 'SSE 缺少 assistant 事件');
      WebSseSmoke.assert(observed.types.has('tool_result'), 'SSE 缺少 tool_result 事件');
      WebSseSmoke.assert(observed.finalText.includes('A'), '最终回复未包含用户选择');
      return { frames: observed.frames, types: [...observed.types].sort(), finalText: observed.finalText };
    } finally {
      controller.abort();
      await host.close();
    }
  }

  /**
   * 轮询 state 直到谓词为真（100 × 50ms 上限）。
   * @param {object} info 宿主监听信息。
   * @param {object} config 工作台配置。
   * @param {string} sessionId 会话 id。
   * @param {(state: object) => boolean} predicate 完成判据。
   * @returns {Promise<object>} 命中的 state。
   */
  static async waitForState(info, config, sessionId, predicate) {
    const url =
      `${config.workbenchUrl}/api/sessions/${encodeURIComponent(sessionId)}/state` +
      `?token=${encodeURIComponent(config.token)}`;
    for (let i = 0; i < 100; i += 1) {
      const state = await WebSseSmoke.getJson(url);
      if (predicate(state)) return state;
      await sleep(50);
    }
    throw new SmokeAssertion('等待 state 超时（5s）');
  }

  /**
   * 带重试的 fetch（仅对网络错误与 5xx 重试；4xx 立即返回给调用方断言）。
   *
   * 为什么需要：`npm run verify` 的 coverage 阶段多个 fork 并行，回环连接在
   * Windows 高负载下偶发 connect 抖动；一次性 fetch 会让端到端冒烟变成 flaky。
   * @param {string|URL} url 地址。
   * @param {object} [init] fetch 选项。
   * @param {string} [label] 错误说明。
   * @returns {Promise<Response>} 响应。
   */
  static async request(url, init, label = 'request') {
    let lastError;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (init?.signal?.aborted === true) {
        throw new SmokeAssertion(`${label} 已取消`);
      }
      try {
        const response = await fetch(url, init);
        if (response.status < 500) return response;
        lastError = new Error(`HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await sleep(50);
    }
    const cause = lastError?.cause;
    throw new SmokeAssertion(
      `${label} 连接失败（重试 100 次）：${lastError instanceof Error ? lastError.message : String(lastError)}` +
        `${cause === undefined ? '' : ` / cause=${String(cause.code ?? cause.message ?? cause)}`}`,
    );
  }

  /**
   * GET JSON（对回环连接抖动做有限重试）。
   * @param {string|URL} url 地址。
   * @returns {Promise<object>} 解析后的对象。
   */
  static async getJson(url) {
    const response = await WebSseSmoke.request(url, undefined, `GET ${String(url)}`);
    WebSseSmoke.assert(response.ok, `GET ${String(url)} → HTTP ${response.status}`);
    return response.json();
  }

  /**
   * POST JSON。
   * @param {string|URL} url 地址。
   * @param {object} body 载荷。
   * @returns {Promise<object>} 解析后的响应。
   */
  static async postJson(url, body) {
    const response = await WebSseSmoke.request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      `POST ${String(url)}`,
    );
    WebSseSmoke.assert(response.ok, `POST ${String(url)} → HTTP ${response.status}`);
    return response.json();
  }

  /**
   * 断言。
   * @param {boolean} condition 条件。
   * @param {string} message 失败说明。
   * @returns {void}
   */
  static assert(condition, message) {
    if (!condition) throw new SmokeAssertion(message);
  }
}

try {
  const result = await WebSseSmoke.run();
  console.log(
    `[web:sse] OK —— SSE ${String(result.frames)} 帧（${result.types.join(',')}）/ ` +
      `最终回复：${result.finalText}`,
  );
} catch (error) {
  console.error(
    `[web:sse] 失败 —— ${error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)}`,
  );
  process.exitCode = 1;
}
