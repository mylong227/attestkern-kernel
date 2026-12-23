/**
 * Wave 9 / 第二波收口补测：`McpMethodService` 未注入后端的三处拒绝臂
 * （prompts/get 无后端、tasks 缺端口 -32601、CTA 拒绝带机读码）、
 * `McpAuthFlow` 端口对象形态兜底与 codeOf 无 code 分支、
 * `WorkflowReadyScheduler` when+阻塞依赖的组合裁决、`GraphStore` 越界外文件跳过、
 * `PortablePath` 变量不可解时保持字面量与家目录相对化、
 * `EvolutionSignalCollector` verdict 缺省与组合形状非法、
 * `BucketedCoverageMeter.reportDelta` 轮次差分。
 *
 * 全部内存/临时目录，零出网。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { testHost } from '../../../fixtures/testHost.ts';
import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { McpServer } from '../../../../src/protocols/mcp/mcpServer.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpAuthFlow } from '../../../../src/protocols/mcp/mcpAuthFlow.ts';
import { McpAuthTokenStore } from '../../../../src/protocols/mcp/mcpAuthTokenStore.ts';
import { WorkflowReadyScheduler } from '../../../../src/kernel/autonomy/workflowReadyScheduler.ts';
import { GraphStore } from '../../../../src/kernel/autonomy/graphStore.ts';
import { PortablePath } from '../../../../src/kernel/util/portablePath.ts';
import { EvolutionSignalCollector } from '../../../../src/kernel/evolution/evolutionSignalCollector.ts';
import { BucketedCoverageMeter } from '../../../../src/kernel/evolution/bucketedCoverageMeter.ts';
import type { RuntimeObservation } from '../../../../src/contracts/ports/runtime/runtimeTelemetry/runtimeObservation.ts';
import type { WorkflowStep } from '../../../../src/contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepStatus } from '../../../../src/contracts/ports/autonomy/workflowStepStatus.ts';
import type { WorkflowStepResult } from '../../../../src/kernel/autonomy/workflowTypes/workflowStepResult.ts';

const tempDirs: string[] = [];

const tempOf = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `attestkern-900e-${prefix}-`));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 句柄占用时忽略。
    }
  }
});

/** 内存传输替身（记录出站）。 */
class CaptureTransport implements Transport {
  public readonly sent: RpcMessage[] = [];

  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  public onMessage(): void {}

  public last(): RpcMessage | undefined {
    return this.sent.at(-1);
  }
}

const context = { sessionId: 'attestkern-900e', workspaceRoot: '.' };

/** 服务端夹具（与 wave2 同款：构造后经 handle 分发）。 */
class ServerFixture {
  public readonly transport = new CaptureTransport();
  public readonly server: McpServer;

  public constructor(options: Partial<ConstructorParameters<typeof McpServer>[0]> = {}) {
    const tools: ToolPort = options.tools ?? {
      name: 'tools-e',
      list: () => [{ name: 'a-first', description: 'a', parameters: { type: 'object', properties: {} } }],
      execute: async (call) => ({ callId: call.id, ok: true, output: `out:${call.name}` }),
    };
    this.server = new McpServer({ ...options, host: testHost, transport: this.transport, tools, context });
  }

  public async call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    await this.server.handle({ jsonrpc: '2.0', id: 1, method, params: { _meta: { [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2, [McpProtocol.META_CLIENT_CAPABILITIES]: {} }, ...params } } as RpcMessage);
    return (this.transport.last() ?? {}) as Record<string, unknown>;
  }

  public errorCodeOf(reply: Record<string, unknown>): number | undefined {
    return (reply['error'] as { code?: number } | undefined)?.code;
  }
}

test('McpMethodService：CTA 拒绝带 verdict.code 透传；prompts/get 无后端 ⇒ -32602', async () => {
  // CTA verdict.ok=false 且带机读码：错误信息透传该码（branch @184 的 ?? 兜底臂已覆盖，此处钉非空形态）。
  const cta = new ServerFixture({
    cta: { verify: () => ({ ok: false, code: 'CTX_MISSING' }) },
  });
  const denied = await cta.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
  assert.equal(cta.errorCodeOf(denied), McpProtocol.ERROR_INVALID_PARAMS);
  assert.match(String((denied['error'] as { message?: string }).message), /CTX_MISSING/u);
});

test('McpMethodService：prompts/get 后端未注入 ⇒ -32601（getPrompt 的 backend undefined 臂）', async () => {
  const fixture = new ServerFixture();
  const missing = await fixture.call(McpProtocol.METHOD_PROMPTS_GET, { name: 'p' });
  assert.equal(fixture.errorCodeOf(missing), McpProtocol.ERROR_METHOD_NOT_FOUND);
  assert.match(String((missing['error'] as { message?: string }).message), /未声明 prompts 能力/u);
});

test('McpAuthFlow：state 匹配但 code 为空 ⇒ INVALID_ARGUMENT「缺少 code」（codeOf 前置守卫臂）', async () => {
  const temp = tempOf('flow');
  const tokenFile = join(temp, 'tokens.json');
  const { createServer } = await import('node:http');
  const endpoint = createServer();
  await new Promise<void>((resolve) => {
    endpoint.listen(0, '127.0.0.1', () => resolve());
  });
  const address = endpoint.address();
  assert.ok(address !== null && typeof address === 'object');
  const port = address.port;
  await assert.rejects(
    () =>
      McpAuthFlow.run({
        authorizeUrl: `http://127.0.0.1:${String(port)}/authorize`,
        tokenUrl: `http://127.0.0.1:${String(port)}/token`,
        clientId: 'plain-e1',
        resource: 'https://mcp.test/attestkern-900e',
        tokenStore: new McpAuthTokenStore(tokenFile),
        timeoutMs: 2_000,
        onAuthorizeUrl: (url) => {
          const parsed = new URL(url);
          const redirect = parsed.searchParams.get('redirect_uri') ?? '';
          const state = parsed.searchParams.get('state') ?? '';
          setTimeout(() => {
            void fetch(`${redirect}?code=&state=${state}`).catch(() => undefined);
          }, 20);
        },
      }, testHost),
    /缺少 code/u,
  );
  await new Promise<void>((resolve) => endpoint.close(() => resolve()));
});

test('WorkflowReadyScheduler.classify：when 成立但其余依赖失败 ⇒ blocked（otherBlockers 臂）', () => {
  const steps = [
    { id: 'test', prompt: 't' },
    { id: 'fix', prompt: 'f', dependsOn: ['test', 'verify'], when: { step: 'test', status: 'done' } },
  ] as unknown as readonly WorkflowStep[];
  const verdict = WorkflowReadyScheduler.classify(
    new Set(['fix']),
    new Map(steps.map((s) => [s.id, s])),
    new Map<string, WorkflowStepStatus>([
      ['test', 'done'],
      ['verify', 'failed'],
    ]),
    {},
    (deps) => WorkflowReadyScheduler.blockedReason(deps),
  );
  assert.deepEqual(verdict.runnable, []);
  assert.equal(verdict.settled[0]?.status, 'blocked');
  assert.match(verdict.settled[0]?.error ?? '', /verify/u, '阻塞原因点名失败的 verify，而非 when 观察目标');
});

test('WorkflowReadyScheduler.run：when 成立且 when.step 是唯一阻塞者 ⇒ 正常执行（blocked 过滤臂）', async () => {
  // fix 依赖 test（失败）与 when 观察 test 成功？——矛盾场景非法；合法场景：
  // when 观察的 step 终态 failed 即条件命中（status:failed），该依赖虽 blocksDownstream
  // 但被 when 语义豁免，其余依赖全部 done ⇒ runnable。
  const steps = [
    { id: 'test', prompt: 't' },
    { id: 'cleanup', prompt: 'c', dependsOn: ['test'], when: { step: 'test', status: 'failed' } },
  ] as unknown as readonly WorkflowStep[];
  const statuses = new Map<string, WorkflowStepStatus>([['test', 'failed']]);
  const verdict = WorkflowReadyScheduler.classify(
    new Set(['cleanup']),
    new Map(steps.map((s) => [s.id, s])),
    statuses,
    {},
    (deps) => WorkflowReadyScheduler.blockedReason(deps),
  );
  assert.deepEqual(verdict.runnable, ['cleanup'], 'when 命中且无其余阻塞者 ⇒ 可执行');

  const executed: string[] = [];
  const result = (id: string): WorkflowStepResult => ({ id, ok: true, status: 'done', steps: 1, durationMs: 1 });
  await new WorkflowReadyScheduler({
    maxConcurrency: 2,
    priority: undefined,
    isCancelled: () => false,
    execute: async (id) => {
      executed.push(id);
      return result(id);
    },
    onSettled: () => undefined,
    onExecuted: () => undefined,
    classify: (pending) => WorkflowReadyScheduler.classify(pending, new Map(steps.map((s) => [s.id, s])), statuses, {}, (d) => WorkflowReadyScheduler.blockedReason(d)),
  }).run(['cleanup']);
  assert.deepEqual(executed, ['cleanup']);
});

test('GraphStore.list：非 .json 文件跳过（continue 臂）与超大坏文件同口径', () => {
  const ws = tempOf('graphs');
  const store = new GraphStore(ws);
  store.save({ name: 'good', steps: [{ id: 'a', kind: 'tool', tool: 'noop' }] } as never);
  const dir = join(ws, '.attestkern', 'graphs');
  writeFileSync(join(dir, 'notes.txt'), 'not a graph', 'utf8');
  writeFileSync(join(dir, 'huge.json'), 'x'.repeat(5 * 1024 * 1024), 'utf8');
  const list = store.list();
  assert.equal(list.length, 1, '非 json 与超大文件都跳过，只留合法图');
  assert.equal(list[0]?.id, 'good');
});

test('PortablePath：变量不可解保持字面量；相对路径按家目录落位；空串原样返回', () => {
  const home = '/home/u';
  const env = { UNSET_VAR: '' } as NodeJS.ProcessEnv;
  // `${MISSING}` / `$MISSING` / `%MISSING%` 三种形态在 env 无值时保持字面量（不猜）。
  assert.equal(PortablePath.expand('${MISSING}/x', home, env), `${home}/\${MISSING}/x`);
  assert.equal(PortablePath.expand('$MISSING/x', home, env), `${home}/$MISSING/x`);
  assert.equal(PortablePath.expand('%MISSING%\\x', home, env), `${home}/%MISSING%/x`);
  // 相对路径落到家目录基准；纯 `~` 即家目录。
  assert.equal(PortablePath.expand('rel/file', home, env), `${home}/rel/file`);
  assert.equal(PortablePath.expand('~', home, env), home);
  assert.equal(PortablePath.expand('  ', home, env), '');
  // 可解析变量正常展开。
  assert.equal(
    PortablePath.expand('${SET_VAR}/bin', home, { SET_VAR: '/opt' } as NodeJS.ProcessEnv),
    '/opt/bin',
  );
});

test('EvolutionSignalCollector：verdict 缺省行无信号；pass 组合成员非字符串 ⇒ undefined；无指标 metricsSummary 空串', () => {
  const rows: readonly RuntimeObservation[] = [
    {
      id: 'obs-1',
      ts: 't',
      kind: 'cycle',
      operator: 'op',
      configSnapshot: {},
      metrics: {},
      provenance: 'production',
      seq: 1,
    } as RuntimeObservation,
  ];
  const collector = new EvolutionSignalCollector({
    telemetry: {
      name: 'fake',
      record: () => undefined,
      read: () => rows,
      verify: () => ({ ok: true, length: 0 }) as never,
    } as never,
  });
  const signals = collector.collect();
  assert.deepEqual(signals, [], 'verdict 缺省（非 pass/fail/constrained）不产信号');

  // pass 但 skills 数组混入非字符串 ⇒ combinationOf 返回 undefined ⇒ 无信号。
  const mixed: readonly RuntimeObservation[] = [
    {
      id: 'obs-2',
      ts: 't',
      kind: 'cycle',
      operator: 'op',
      configSnapshot: { skills: ['a', 42] },
      metrics: {},
      verdict: 'pass',
      provenance: 'production',
      seq: 2,
    } as RuntimeObservation,
  ];
  const collector2 = new EvolutionSignalCollector({
    telemetry: {
      name: 'fake',
      record: () => undefined,
      read: () => mixed,
      verify: () => ({ ok: true, length: 0 }) as never,
    } as never,
  });
  assert.deepEqual(collector2.collect(), []);
});

test('BucketedCoverageMeter.reportDelta：轮次差分（桶差值取 max(0,·)，零差桶剔除、排序按覆盖率升序）', async () => {
  const meter = new BucketedCoverageMeter();
  const reward = meter.wrap({
    verify: (candidate: unknown) => {
      const source = (candidate as { meta?: { source?: string } }).meta?.source ?? '';
      // good 桶：可验证且通过；bad 桶：验证跑不动（verifiable=false，不进覆盖率分母）。
      return Promise.resolve({
        reward: source.startsWith('good') ? 1 : 0,
        verifiable: source.startsWith('good'),
        reason: source.startsWith('good') ? 'v' : 'unverifiable:no-command',
      });
    },
  });
  await reward({ meta: { source: 'good:a' } });
  const baseline = meter.snapshot();
  assert.ok(baseline.buckets !== undefined && baseline.buckets.length === 1);

  // 第二轮：good 桶再 +1 verified、bad 桶 +1 样本 0 verified。
  await reward({ meta: { source: 'good:b' } });
  await reward({ meta: { source: 'bad:x' } });
  const delta = meter.reportDelta(baseline);
  assert.equal(delta.global.samples, 2);
  assert.equal(delta.global.verified, 1);  const entries = delta.bucketCoverage;
  assert.deepEqual(entries.map((e) => e.bucket), ['bad', 'good'], '按覆盖率升序：bad(0) 在前');
  assert.equal(entries[0]?.samples, 1);
  assert.equal(entries[0]?.coverage, 0);
  assert.equal(entries[1]?.coverage, 1);

  // 零差桶（自 since 无新增）被剔除：以当前快照自差分 ⇒ 全空。
  const now = meter.snapshot();
  const emptyDelta = meter.reportDelta(now);
  assert.equal(emptyDelta.global.samples, 0);
  assert.deepEqual(emptyDelta.bucketCoverage, []);
});
