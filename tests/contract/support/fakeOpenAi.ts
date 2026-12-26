/**
 * 测试用假 OpenAI 兼容端点（`eval:inject` 与 `route:compare` 共用）。
 *
 * 为什么抽共享件：两个 CLI 的真实档回归都需要「同进程起端点 → 子进程 CLI 打进来」；
 * 各写一份响应形状迟早漂移（AGENTS.md §5）。本类只服务测试，不进 `src/`、不进公开面。
 *
 * 响应策略（按 prompt 形态分派）：
 *  - 精排 prompt（含编号候选）→ 原序 `1 2 3`；
 *  - 改写 prompt（含 `当前查询：`）→ 回显查询；
 *  - 其余（含路由任务 prompt）→ `ok`（假端点不伪造可判分答案；质量判据由 mock 档负责）。
 */
import { createServer, type Server } from 'node:http';

import { SafePort } from '../../../src/kernel/workbench/safePort.ts';
import { SafePortProbe } from '../../../src/kernel/workbench/safePortProbe.ts';

/** 假端点：`start()` 后从 `baseUrl` 取 OpenAI 兼容根。 */
export class FakeOpenAiServer {
  /** 兼容端点根（含 `/v1`）。 */
  public readonly baseUrl: string;
  /** 底层 HTTP 服务。 */
  private readonly server: Server;

  private constructor(server: Server, baseUrl: string) {
    this.server = server;
    this.baseUrl = baseUrl;
  }

  /**
   * 启动回环假端点（端口 0）。
   * @returns {Promise<FakeOpenAiServer>} 已监听的实例。
   */
  public static async start(): Promise<FakeOpenAiServer> {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const text = FakeOpenAiServer.replyFor(Buffer.concat(chunks).toString('utf8'));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'fake-completion',
            object: 'chat.completion',
            created: 0,
            model: 'fake-local',
            choices: [
              { index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
      });
    });
    const port = await new SafePort(new SafePortProbe().allocate).acquire('127.0.0.1');
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    return new FakeOpenAiServer(server, `http://127.0.0.1:${String(port)}/v1`);
  }

  /**
   * 按 prompt 形态生成回复文本（确定性）。
   * @param {string} rawBody 请求体 JSON 文本。
   * @returns {string} assistant 文本。
   */
  private static replyFor(rawBody: string): string {
    let content = '';
    try {
      const body = JSON.parse(rawBody) as { messages?: { content?: string }[] };
      content = String(body.messages?.at(-1)?.content ?? '');
    } catch {
      return 'ok';
    }
    const candidates = content.split('\n').filter((line) => /^\s*\d+\.\s/u.test(line)).length;
    if (candidates > 0) {
      return Array.from({ length: candidates }, (_, index) => String(index + 1)).join(' ');
    }
    const query = /当前查询：([\s\S]+)$/u.exec(content)?.[1]?.trim();
    if (query !== undefined && query !== '') return query;
    const task = /(?:f|m|r)(\d+)/u.exec(content);
    if (task !== null) return `ANSWER-${task[1]}`;
    return 'ok';
  }

  /**
   * 关闭端点（先断开 keep-alive，避免 close 挂起）。
   * @returns {Promise<void>} 关闭完成。
   */
  public async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}
