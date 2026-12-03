import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { test } from 'vitest';
import { ResponsesModel } from '../../src/kernel/adapters/model/responsesModel.ts';

class ResponsesCapture {
  public readonly requests: Record<string, unknown>[] = [];
  private readonly server = createServer((request, response) => { void this.respond(request, response); });

  public async start(): Promise<string> {
    await new Promise<void>((resolve) => { this.server.listen(0, '127.0.0.1', resolve); });
    const address = this.server.address();
    assert.ok(address && typeof address !== 'string');
    return 'http://127.0.0.1:' + address.port + '/v1';
  }

  public async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => { this.server.close((error) => error ? reject(error) : resolve()); });
  }

  private async respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let text = '';
    for await (const bytes of request) text += String(bytes);
    const body = JSON.parse(text) as Record<string, unknown>;
    this.requests.push(body);
    const result = { id: 'local-response', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] };
    response.writeHead(200, { 'content-type': body['stream'] ? 'text/event-stream' : 'application/json' });
    response.end(body['stream'] ? 'data: ' + JSON.stringify({ type: 'response.completed', response: result }) + '\n\n' : JSON.stringify(result));
  }
}

test('Responses 普通与流式请求都传递输出上限，未配置时保留端点默认', async () => {
  const capture = new ResponsesCapture();
  const baseUrl = await capture.start();
  const model = new ResponsesModel({ baseUrl, apiKey: 'local-test-only', model: 'local-test' });
  const request = { messages: [{ role: 'user' as const, content: 'test' }], tools: [], maxOutputTokens: 8, reasoningEffort: 'medium' as const };
  try {
    await model.generate(request);
    await model.stream(request, { onText: () => {} });
    await model.generate({ messages: request.messages, tools: [] });
    assert.equal(capture.requests[0]?.['max_output_tokens'], 8);
    assert.equal(capture.requests[1]?.['max_output_tokens'], 8);
    assert.deepEqual(capture.requests[1]?.['reasoning'], { effort: 'medium' });
    assert.equal(Object.hasOwn(capture.requests[2]!, 'max_output_tokens'), false);
  } finally {
    await capture.close();
  }
});
