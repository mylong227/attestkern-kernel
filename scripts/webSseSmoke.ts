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

import { Agent, fetch, type RequestInit, type Response } from 'undici';

import { WebDemoHost } from '../examples/web/hostServer.mjs';

/** 宿主监听信息（WebDemoHost.listen() 返回形状）。 */
interface HostListenInfo {
  /** 本宿主监听地址。 */
  url: string;
  /** 实际监听端口（回环分配）。 */
  port: number;
  /** 内核工作台地址（SSE/state/answers 对接面）。 */
  workbenchUrl: string;
  /** 工作台访问令牌。 */
  token: string;
}

/** GET /api/config 载荷。 */
interface WorkbenchConfig {
  /** 工作台地址（与宿主监听信息一致）。 */
  workbenchUrl: string;
  /** 工作台访问令牌（与宿主监听信息一致）。 */
  token: string;
}

/** POST /api/tasks 载荷。 */
interface TaskCreated {
  /** 新会话 id（`sess-web-` 前缀）。 */
  sessionId: string;
}

/** state 投影（WorkbenchServer 投影的冒烟所需最小面）。 */
interface SessionStateView {
  /** 待用户回答的提问（未出现时缺省）。 */
  pendingAsk?: { questions: { id: string }[] };
  /** 投影消息列表。 */
  messages: { role: string; content: unknown; kind?: string; toolName?: string }[];
}

/** 冒烟观测结果。 */
interface SmokeResult {
  /** 收到的 SSE 帧数。 */
  frames: number;
  /** 出现过的事件类型（字典序）。 */
  types: string[];
  /** 最终助手回复文本。 */
  finalText: string;
}

class WebSseSmoke {
  private readonly client = new Agent({ connectTimeout: 5_000, headersTimeout: 5_000 });

  public async run(): Promise<SmokeResult> {
    let phase = 'listen';
    const watchdog = setTimeout(() => {
      console.error('[web:sse] 超时', { phase, resources: process.getActiveResourcesInfo() });
      process.exit(1);
    }, 25_000);
    watchdog.unref();
    const host = new WebDemoHost({ port: 0 });
    const controller = new AbortController();
    const observed = { frames: 0, types: new Set<string>(), finalText: '' };
    let reader: Promise<void> | undefined;
    let streamError: unknown;
    try {
      const info: HostListenInfo = await host.listen();
      const html = await (await this.request(info.url, undefined, 'GET 静态 UI')).text();
      WebSseSmoke.assert(html.includes('<title>'), '静态 UI 未正常返回');

      const config = await this.getJson<WorkbenchConfig>(new URL('/api/config', info.url));
      WebSseSmoke.assert(
        config.workbenchUrl === info.workbenchUrl,
        `config.workbenchUrl 不一致：${String(config.workbenchUrl)} vs ${info.workbenchUrl}`,
      );
      WebSseSmoke.assert(config.token === info.token, 'config.token 不一致');

      const created = await this.postJson<TaskCreated>(new URL('/api/tasks', info.url), {
        prompt: '请先问我部署环境，然后汇报。',
      });
      WebSseSmoke.assert(
        typeof created.sessionId === 'string' && created.sessionId.startsWith('sess-web-'),
        'POST /api/tasks 未返回 sessionId',
      );

      const conflict = await this.request(
        new URL('/api/tasks', info.url),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prompt: '并发任务' }),
        },
        'POST /api/tasks 并发探测',
      );
      WebSseSmoke.assert(conflict.status === 409, `并发任务应 409，实际 ${conflict.status}`);
      await conflict.arrayBuffer();

      const eventsUrl =
        `${config.workbenchUrl}/api/sessions/${encodeURIComponent(created.sessionId)}/events` +
        `?token=${encodeURIComponent(config.token)}`;
      const stream = await this.request(
        eventsUrl,
        {
          headers: { accept: 'text/event-stream' },
          signal: controller.signal,
        },
        'GET SSE 流',
      );
      WebSseSmoke.assert(stream.status === 200, `SSE 应 200，实际 ${stream.status}`);
      const body = stream.body;
      if (body === null) throw new Error('SSE 缺少响应体');
      reader = (async () => {
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of body) {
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
      })().catch((error: unknown) => {
        if (!controller.signal.aborted) streamError = error;
      });

      const pending = await this.waitForState(config, created.sessionId, (state) => state.pendingAsk !== undefined);
      const question = pending.pendingAsk.questions[0];
      WebSseSmoke.assert(question?.id === 'env', 'pendingAsk 未包含预期问题 env');
      await this.postJson(
        new URL(
          `${config.workbenchUrl}/api/sessions/${encodeURIComponent(created.sessionId)}/answers` +
            `?token=${encodeURIComponent(config.token)}`,
          info.url,
        ),
        { answers: [{ id: question.id, selected: ['A（推荐）'] }] },
      );

      phase = 'waitForIdle';
      await host.waitForIdle();
      phase = 'finalState';
      const finalState = await this.waitForState(config, created.sessionId, (state) =>
        state.messages.some((message) => message.role === 'assistant' && String(message.content).includes('A')),
      );
      const finalAssistant = finalState.messages.filter((message) => message.role === 'assistant').at(-1);
      observed.finalText = String(finalAssistant?.content ?? '');
      WebSseSmoke.assert(
        finalState.messages.some((message) => message.kind === 'tool' && message.toolName === 'ask_user'),
        'state 投影缺少 ask_user 工具消息',
      );
      const requiredEvents = ['user', 'assistant', 'tool_result'];
      for (let attempt = 0; attempt < 100 && requiredEvents.some((type) => !observed.types.has(type)); attempt += 1) {
        if (streamError !== undefined) throw streamError;
        await sleep(50);
      }
      for (const type of requiredEvents) WebSseSmoke.assert(observed.types.has(type), `SSE 缺少 ${type} 事件`);
      WebSseSmoke.assert(observed.finalText.includes('A'), '最终回复未包含用户选择');
      return { frames: observed.frames, types: [...observed.types].sort(), finalText: observed.finalText };
    } finally {
      phase = 'cancel-stream';
      controller.abort();
      try {
        phase = 'close-client';
        await this.client.destroy();
        phase = 'finish-reader';
        await reader;
      } finally {
        phase = 'close-host';
        await host.close();
        clearTimeout(watchdog);
      }
    }
  }

  /** 轮询 state 直到谓词为真。 */
  private async waitForState(
    config: WorkbenchConfig,
    sessionId: string,
    predicate: (state: SessionStateView) => boolean,
  ): Promise<SessionStateView> {
    const url =
      `${config.workbenchUrl}/api/sessions/${encodeURIComponent(sessionId)}/state` +
      `?token=${encodeURIComponent(config.token)}`;
    for (let i = 0; i < 100; i += 1) {
      const state = await this.getJson<SessionStateView>(url);
      if (predicate(state)) return state;
      await sleep(50);
    }
    throw new Error('等待 state 超时（5s）');
  }

  /** 在时限内重试回环连接错误和 5xx。 */
  private async request(url: string | URL, init?: RequestInit, label: string = 'request'): Promise<Response> {
    const signal = init?.signal ?? AbortSignal.timeout(5_000);
    let lastError;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (signal.aborted) throw new Error(`${label} 超时或已取消`, { cause: lastError });
      try {
        const response = await fetch(url, { ...init, signal, dispatcher: this.client });
        if (response.status < 500) return response;
        await response.body?.cancel();
        lastError = new Error(`HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await sleep(50);
    }
    const cause = lastError?.cause;
    throw new Error(
      `${label} 连接失败（重试 100 次）：${lastError instanceof Error ? lastError.message : String(lastError)}` +
        `${cause === undefined ? '' : ` / cause=${String(cause.code ?? cause.message ?? cause)}`}`,
    );
  }

  private async getJson<T>(url: string | URL): Promise<T> {
    const response = await this.request(url, undefined, `GET ${String(url)}`);
    WebSseSmoke.assert(response.ok, `GET ${String(url)} → HTTP ${response.status}`);
    return response.json() as Promise<T>;
  }

  private async postJson<T>(url: string | URL, body: object): Promise<T> {
    const response = await this.request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      `POST ${String(url)}`,
    );
    WebSseSmoke.assert(response.ok, `POST ${String(url)} → HTTP ${response.status}`);
    return response.json() as Promise<T>;
  }

  /**
   * 断言。
   * @param condition 条件。
   * @param message 失败说明。
   */
  public static assert(condition: boolean, message: string): void {
    if (!condition) throw new Error(message);
  }
}

try {
  const result = await new WebSseSmoke().run();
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
