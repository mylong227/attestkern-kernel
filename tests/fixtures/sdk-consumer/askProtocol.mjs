import assert from 'node:assert/strict';
import { AttestError, AttestKernel, ErrorCode, MemoryStorage } from '@attestkern/kernel';
import { Container, PermissionGate, PluginManager } from '@attestkern/kernel/runtime';

const method = 'probe.v1.ask';

/** 宿主只交给协议一个任务入口。客户端不能指定工作区、审批策略或已有会话。 */
class AskProtocol {
  /** @param {string} name @param {Pick<import('@attestkern/kernel').AgentPort, 'runTask'> | undefined} agent */
  constructor(name, agent) {
    this.meta = { name, permissions: ['rpc.register'] };
    this.agent = agent;
  }

  apply(context) {
    if (typeof this.agent?.runTask !== 'function') {
      throw new AttestError(ErrorCode.CONFIG_ERROR, '问答协议缺少任务端口');
    }
    context.registerRpc(method, async params => {
      if (params === null || typeof params !== 'object' || Array.isArray(params)
        || Object.keys(params).length !== 1 || !Object.hasOwn(params, 'prompt')
        || typeof params.prompt !== 'string' || params.prompt.trim() === '') {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '问答请求只接受非空 prompt');
      }
      const result = await this.agent.runTask(params.prompt);
      if (result.aborted || result.truncated || result.interrupted || result.finalText === undefined) {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, '任务未完成');
      }
      return { sessionId: result.sessionId, answer: result.finalText };
    });
  }
}

const prompts = [];
const kernel = await AttestKernel.create({
  workspaceRoot: process.cwd(), storage: new MemoryStorage(), receipts: false, telemetry: false,
  model: {
    name: 'protocol-probe',
    generate: async ({ messages }) => {
      const prompt = messages.findLast(message => message.role === 'user')?.content;
      prompts.push(prompt);
      return { text: '已收到' };
    },
  },
});
const agent = { runTask: task => kernel.runTask(task) };
const blocked = new PluginManager(new Container(), PermissionGate.denyAll());
const host = new PluginManager(new Container(), PermissionGate.fromList(['rpc.register']));
const protocol = new AskProtocol('ask', agent);
try {
  await assert.rejects(blocked.register(protocol), { code: ErrorCode.PERMISSION_DENIED });
  assert.equal(blocked.rpcHandlerOf(method), undefined);
  await assert.rejects(host.register(new AskProtocol('ask', undefined)), { code: ErrorCode.CONFIG_ERROR });
  assert.deepEqual(host.names(), []);
  assert.equal(host.rpcHandlerOf(method), undefined);

  await host.register(protocol);
  const ask = host.rpcHandlerOf(method);
  assert.equal(typeof ask, 'function');
  await assert.rejects(host.register(protocol), { code: ErrorCode.ALREADY_EXISTS });
  await assert.rejects(host.register(new AskProtocol('other', agent)), { code: ErrorCode.CONFLICT });
  assert.equal(host.rpcHandlerOf(method), ask);
  assert.deepEqual(host.rpcMethods(), [{ method, plugin: protocol.meta.name }]);

  for (const params of [{}, { prompt: 7 }, { prompt: ' ' }, { prompt: '执行', approvals: 'allow' }]) {
    await assert.rejects(ask(params), { code: ErrorCode.INVALID_ARGUMENT });
  }
  assert.deepEqual(prompts, []);
  const reply = await ask({ prompt: '确认连接' });
  assert.deepEqual(prompts, ['确认连接']);
  assert.ok(reply.sessionId.length > 0);
  assert.deepEqual(reply, { sessionId: reply.sessionId, answer: '已收到' });
  await host.uninstall(protocol.meta.name);
  assert.equal(host.rpcHandlerOf(method), undefined);
  process.stdout.write(JSON.stringify({ method, answer: reply.answer, remaining: host.rpcMethods() }));
} finally {
  await host.disposeAll();
  await kernel.close();
}
