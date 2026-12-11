/**
 * 覆盖补测：`adapters/tool/meta/` 的 `agent_identity` 与 `sketch_write`。
 *
 * - `agentIdentityTool`：五种 operation 分发、缺省参数、未知 operation、端口异常兜底，
 *   全部经注入的 `AgentIdentityPort` 桩（不生成真密钥、不签名真负载）。
 * - `sketchWriteTool`：格式白名单（含原型链键必须被拒）、空 name/content、slug 清洗与截断、
 *   时间戳前缀、context.workspaceRoot 优先、WorkspaceGuard 复核、写盘失败兜底。
 *   落盘走真实临时目录（前缀 `attestkern-cov-n-`）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import type { AgentIdentityClaims } from '../../../../src/contracts/ports/runtime/agentIdentity/agentIdentityClaims.ts';
import type { AgentIdentityPort } from '../../../../src/contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import { AgentIdentityTool } from '../../../../src/kernel/adapters/tool/meta/agentIdentityTool.ts';
import { SketchWriteTool } from '../../../../src/kernel/adapters/tool/meta/sketchWriteTool.ts';

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({
  id,
  name: 'test-tool',
  arguments: args,
});

const contextOf = (workspaceRoot = 'C:/configured'): ToolContext => ({
  sessionId: 'sess-1',
  workspaceRoot,
});

const claims: AgentIdentityClaims = {
  agentRuntimeId: 'runtime-1',
  taskId: 'task-1',
  timestamp: '2026-01-01T00:00:00.000Z',
};

class StubIdentity implements AgentIdentityPort {
  public failOn: string | undefined;

  private maybeFail(method: string): void {
    if (this.failOn === method) throw new Error(`${method}-boom`);
  }

  public runtimeId(): string {
    this.maybeFail('runtimeId');
    return 'runtime-1';
  }

  public publicKeySsh(): string {
    return 'ssh-ed25519 AAAA-stub';
  }

  public sign(payload: string): string {
    return `sig:${payload}`;
  }

  public verify(payload: string, signatureB64: string): boolean {
    return signatureB64 === `sig:${payload}`;
  }

  public signAssertion(taskId: string): string {
    return `assertion:${taskId}`;
  }

  public verifyAssertion(envelopeB64: string): AgentIdentityClaims | null {
    return envelopeB64 === 'good-envelope' ? claims : null;
  }

  public authorizationHeader(taskId: string): string {
    return `AgentAssertion ${taskId}`;
  }
}

const payloadOf = (text: string | undefined): unknown => JSON.parse(text ?? '{}');

test('agent_identity：定义与 operation 枚举', () => {
  const tool = new AgentIdentityTool(new StubIdentity());
  assert.equal(tool.definition.name, TOOL_NAMES.agentIdentity);
  assert.deepEqual(tool.definition.parameters.required, ['operation']);
  assert.deepEqual((tool.definition.parameters.properties['operation'] as { readonly enum?: unknown } | undefined)?.enum, [
    'show',
    'sign',
    'verify',
    'sign_assertion',
    'verify_assertion',
  ]);
});

test('agent_identity：show（缺省 operation）返回运行时 id 与 ssh 公钥', async () => {
  const tool = new AgentIdentityTool(new StubIdentity());
  for (const operation of [undefined, 'show']) {
    const result = await tool.handle(callOf('id-1', operation === undefined ? {} : { operation }), contextOf());
    assert.equal(result.ok, true);
    assert.equal(result.callId, 'id-1');
    assert.deepEqual(payloadOf(result.output), {
      agent_runtime_id: 'runtime-1',
      public_key_ssh: 'ssh-ed25519 AAAA-stub',
    });
  }
});

test('agent_identity：sign / verify 的载荷与签名缺省为空串', async () => {
  const tool = new AgentIdentityTool(new StubIdentity());
  const signed = await tool.handle(callOf('id-2', { operation: 'sign', payload: 'hello' }), contextOf());
  assert.deepEqual(payloadOf(signed.output), { signature: 'sig:hello' });

  const signedEmpty = await tool.handle(callOf('id-2b', { operation: 'sign' }), contextOf());
  assert.deepEqual(payloadOf(signedEmpty.output), { signature: 'sig:' });

  const valid = await tool.handle(
    callOf('id-3', { operation: 'verify', payload: 'hello', signature: 'sig:hello' }),
    contextOf(),
  );
  assert.deepEqual(payloadOf(valid.output), { valid: true });

  const invalid = await tool.handle(
    callOf('id-3b', { operation: 'verify', payload: 'hello' }),
    contextOf(),
  );
  assert.deepEqual(payloadOf(invalid.output), { valid: false });

  const missingBoth = await tool.handle(callOf('id-3c', { operation: 'verify' }), contextOf());
  assert.deepEqual(payloadOf(missingBoth.output), { valid: false });
});

test('agent_identity：sign_assertion（task_id 缺省 default）与 verify_assertion', async () => {
  const tool = new AgentIdentityTool(new StubIdentity());
  const assertion = await tool.handle(
    callOf('id-4', { operation: 'sign_assertion', task_id: 'task-9' }),
    contextOf(),
  );
  assert.deepEqual(payloadOf(assertion.output), {
    envelope: 'assertion:task-9',
    header: 'AgentAssertion task-9',
  });

  const defaulted = await tool.handle(
    callOf('id-4b', { operation: 'sign_assertion' }),
    contextOf(),
  );
  assert.deepEqual(payloadOf(defaulted.output), {
    envelope: 'assertion:default',
    header: 'AgentAssertion default',
  });

  const verified = await tool.handle(
    callOf('id-5', { operation: 'verify_assertion', envelope: 'good-envelope' }),
    contextOf(),
  );
  assert.deepEqual(payloadOf(verified.output), { valid: true, claims });

  const rejected = await tool.handle(
    callOf('id-5b', { operation: 'verify_assertion', envelope: 'tampered' }),
    contextOf(),
  );
  assert.deepEqual(payloadOf(rejected.output), { valid: false, claims: null });

  const missing = await tool.handle(
    callOf('id-5c', { operation: 'verify_assertion' }),
    contextOf(),
  );
  assert.deepEqual(payloadOf(missing.output), { valid: false, claims: null });
});

test('agent_identity：未知 operation ⇒ ok:false 且保留 callId', async () => {
  const tool = new AgentIdentityTool(new StubIdentity());
  const result = await tool.handle(callOf('id-6', { operation: 'delete_everything' }), contextOf());
  assert.equal(result.ok, false);
  assert.equal(result.callId, 'id-6');
  assert.match(result.error ?? '', /未知 operation: delete_everything/u);
});

test('agent_identity：端口抛错 ⇒ ok:false（fail-closed，不谎报成功）', async () => {
  const identity = new StubIdentity();
  identity.failOn = 'runtimeId';
  const tool = new AgentIdentityTool(identity);
  const result = await tool.handle(callOf('id-7', { operation: 'show' }), contextOf());
  assert.equal(result.ok, false);
  assert.equal(result.callId, 'id-7');
  assert.match(result.error ?? '', /agent_identity 失败: runtimeId-boom/u);
  assert.equal(result.output, undefined);
});

const roots: string[] = [];

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-n-sketch-'));
  roots.push(root);
  return root;
};

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const sketchDirOf = (root: string): string => join(root, '.attestkern', 'sketches');

const filesOf = async (root: string): Promise<readonly string[]> => readdir(sketchDirOf(root));

const savedRelativeOf = (output: string | undefined): string => {
  const matched = /草图已保存: (.+?)（/u.exec(output ?? '');
  assert.ok(matched?.[1] !== undefined, `无法解析输出: ${String(output)}`);
  return matched[1];
};

test('sketch_write：定义与格式白名单（原型链键也被拒）', async () => {
  const root = await tempRoot();
  const tool = new SketchWriteTool(root);
  assert.equal(tool.definition.name, TOOL_NAMES.sketchWrite);
  assert.deepEqual(tool.definition.parameters.required, ['name', 'content']);
  for (const format of ['png', 'Mermaid', '__proto__', 'constructor', 'toString']) {
    const result = await tool.handle(
      callOf('sk-0', { name: 'n', content: 'c', format }),
      contextOf(root),
    );
    assert.equal(result.ok, false, format);
    assert.match(result.error ?? '', /不支持的草图格式/u);
    assert.ok((result.error ?? '').includes(format));
  }
});

test('sketch_write：name / content 为空（含非字符串与纯空白）⇒ ok:false', async () => {
  const root = await tempRoot();
  const tool = new SketchWriteTool(root);
  for (const args of [
    { content: 'c' },
    { name: '', content: 'c' },
    { name: '   ', content: 'c' },
    { name: 7, content: 'c' },
  ]) {
    const result = await tool.handle(callOf('sk-1', args), contextOf(root));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /name 不能为空/u);
  }
  for (const args of [
    { name: 'n' },
    { name: 'n', content: '' },
    { name: 'n', content: '   ' },
    { name: 'n', content: 42 },
  ]) {
    const result = await tool.handle(callOf('sk-1b', args), contextOf(root));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /content 不能为空/u);
  }
});

test('sketch_write：mermaid 缺省格式落盘，文件名含时间戳与清洗后的 slug', async () => {
  const root = await tempRoot();
  const tool = new SketchWriteTool(root);
  const content = 'graph TD; A-->B';
  const result = await tool.handle(
    callOf('sk-2', { name: 'my sketch!', content }),
    contextOf(root),
  );
  assert.equal(result.ok, true);
  const relative = savedRelativeOf(result.output);
  assert.match(relative, /[\\/]?\.attestkern[\\/]sketches[\\/]\d{8}-\d{6}-my-sketch\.mmd$/u);
  assert.match(result.output ?? '', new RegExp(`（${content.length} 字符，格式 mermaid）`, 'u'));
  assert.equal(await readFile(join(root, relative), 'utf8'), content);
  assert.deepEqual(await filesOf(root), [relative.split(/[\\/]/u).at(-1)]);
});

test('sketch_write：svg / text 扩展名；format="" 与非字符串回落 mermaid', async () => {
  const root = await tempRoot();
  const tool = new SketchWriteTool(root);
  const svg = await tool.handle(
    callOf('sk-3', { name: 'diagram', content: '<svg/>', format: 'svg' }),
    contextOf(root),
  );
  assert.equal(svg.ok, true);
  assert.match(savedRelativeOf(svg.output), /-diagram\.svg$/u);

  const text = await tool.handle(
    callOf('sk-3b', { name: 'notes', content: 'hello', format: 'text' }),
    contextOf(root),
  );
  assert.equal(text.ok, true);
  assert.match(savedRelativeOf(text.output), /-notes\.txt$/u);

  const emptyFormat = await tool.handle(
    callOf('sk-3c', { name: 'empty-format', content: 'x', format: '' }),
    contextOf(root),
  );
  assert.equal(emptyFormat.ok, true);
  assert.match(savedRelativeOf(emptyFormat.output), /-empty-format\.mmd$/u);

  const numericFormat = await tool.handle(
    callOf('sk-3d', { name: 'numeric-format', content: 'x', format: 3 }),
    contextOf(root),
  );
  assert.equal(numericFormat.ok, true);
  assert.match(savedRelativeOf(numericFormat.output), /-numeric-format\.mmd$/u);
});

test('sketch_write：slug 清洗（全非法回落 sketch / 连字符合并 / 中文保留 / 截断 48）', async () => {
  const root = await tempRoot();
  const tool = new SketchWriteTool(root);
  const cases: readonly { readonly name: string; readonly expected: string }[] = [
    { name: '!!!', expected: 'sketch' },
    { name: '  ---  ', expected: 'sketch' },
    { name: 'a---b', expected: 'a-b' },
    { name: '-x-', expected: 'x' },
    { name: '设计 图', expected: '设计-图' },
    { name: 'a'.repeat(60), expected: 'a'.repeat(48) },
  ];
  for (const entry of cases) {
    const result = await tool.handle(
      callOf('sk-4', { name: entry.name, content: 'x' }),
      contextOf(root),
    );
    assert.equal(result.ok, true, entry.name);
    const relative = savedRelativeOf(result.output);
    const fileName = relative.split(/[\\/]/u).at(-1) ?? '';
    assert.ok(fileName.endsWith(`-${entry.expected}.mmd`), `${entry.name} => ${fileName}`);
  }
});

test('sketch_write：context.workspaceRoot 优先（子智能体隔离工作树）', async () => {
  const configured = await tempRoot();
  const isolated = await tempRoot();
  const tool = new SketchWriteTool(configured);
  const result = await tool.handle(
    callOf('sk-5', { name: 'isolated', content: 'x' }),
    contextOf(isolated),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(await filesOf(isolated), [savedRelativeOf(result.output).split(/[\\/]/u).at(-1)]);
  assert.deepEqual(await readdir(configured), []);
});

test('sketch_write：写盘失败 ⇒ ok:false 并带错误信息（不抛错）', async () => {
  const root = await tempRoot();
  const blocker = join(root, 'blocker');
  await writeFile(blocker, 'not a directory', 'utf8');
  const tool = new SketchWriteTool(blocker);
  const result = await tool.handle(
    callOf('sk-6', { name: 'n', content: 'x' }),
    contextOf(blocker),
  );
  assert.equal(result.ok, false);
  assert.equal(result.callId, 'sk-6');
  assert.ok((result.error ?? '').length > 0);
});
