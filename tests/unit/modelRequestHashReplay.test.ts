import { createHash } from 'node:crypto';
/**
 * 契约测试：prompt-hash 回放判据（R10/D1）。
 *
 * 锁的不变量：**回滚到检查点后，下一次发给模型的请求与当时那次逐字节等价**。
 *
 * 判据链（全部经生产路径，不用手搓的假请求）：
 *  1. 公开入口 `Agent` + 确定性两步脚本模型跑一个会话，每步的 `requestHash` 落进
 *     `model` 事件 payload（可观测事实，读落盘事件而不是读进程内变量）；
 *  2. 第一步结束后用 `CheckpointManager` 打检查点（此刻事件流 = 第二步请求的上下文基座），
 *     再回滚到该检查点（磁盘事件流被截断到快照）;
 *  3. 用**生产装配**（`AgentStepAssembler.assemble`）在回滚后的会话上重跑那一步，
 *     断言新请求的 `requestHash` 与历史第二步**逐字节等价**；同时断言它不等于第一步的
 *     指纹（防止「拿错这一步」也能通过的假绿）;
 *  4. 变异：把重放请求的一条消息改一个字，`same` 必须为 false——证明判据能抓到
 *     「回滚后被改动」，而不是一张永远为真的空头支票。
 *
 * 自证范围（诚实边界）：本脚本每步只有一个主请求，因此只证明「首请求口径 + 回滚等价」；
 * 续写 / 400 重试 / 降级请求不在探针内（`requestHash` 的口径固定为「本步首个主请求」，
 * 派生请求不写该字段）。测试在 pin 住的注入面开关下运行（repo-map / 工具暴露 / review /
 * planning guard / long-horizon）——默认配置下注入面若本身非确定，判据会合法地不一致，
 * 这是 D1 的已知边界，不是判据失效。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import type {
  AttestRuntime,
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelUsage,
  SessionEvent,
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolPort,
  ToolResult,
} from '../../src/index.ts';
import {
  Agent,
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
} from '../../src/index.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import { GitWorkspaceSnapshot } from '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts';

/** git 不可用时跳过依赖 git 的判据（不把环境缺失当成红）。 */
const gitAvailable = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
import { ModelRequestFingerprint } from '../../src/kernel/core/modelRequestFingerprint.ts';
import { AgentStepAssembler } from '../../src/kernel/composition/agentStepAssembler.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { CancellationToken } from '../../src/kernel/core/loop/cancellationToken.ts';
import { EventPersister } from '../../src/kernel/core/loop/eventPersister.ts';
import { runtimePolicyResolver } from '../../src/kernel/config/runtimePolicyResolver.ts';
import { LongHorizonCoordinator } from '../../src/kernel/autonomy/longHorizonCoordinator.ts';
import { SteeringQueue } from '../../src/kernel/core/steering/steeringQueue.ts';
import { TokenEstimatorCalibrator } from '../../src/foundation/tokenEstimatorCalibrator.ts';
import { CalibrationUnitsJournal } from '../../src/kernel/security/calibrationUnitsJournal.ts';

/** 贯穿本文件的实例：前缀记忆跨用例延续（与旧 static slots 语义一致）。 */
const fingerprint = new ModelRequestFingerprint();

/** 确定性回放域：这些开关只影响注入面，必须在构造任何装配前钉死（进程级，afterAll 还原）。 */
const PINNED_ENV: Readonly<Record<string, string>> = {
  // repo-map 会读工作区文件树；回放判据只关心「事件 → prompt」这一段。
  ATTESTKERN_REPO_MAP: '0',
  // 工具暴露规划会按任务文本裁剪可见集；关掉它让两步的 tools 数组逐字一致。
  ATTESTKERN_TOOL_EXPOSURE: 'off',
  // 独立审查会额外发一次模型请求；本判据只认主循环的两步。
  ATTESTKERN_REVIEW: 'off',
  // 规划指令 / 长时程状态件都是与本判据无关的注入面。
  ATTESTKERN_PLANNING_GUARD: '0',
  ATTESTKERN_LONG_HORIZON: '0',
};

const previousEnv = new Map<string, string | undefined>();
for (const [key, value] of Object.entries(PINNED_ENV)) {
  previousEnv.set(key, process.env[key]);
  process.env[key] = value;
}

afterAll(() => {
  for (const [key, value] of previousEnv) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

/** 检查点标签（`CheckpointManager` 白名单：字母数字与 `_`/`-`）。 */
const CHECKPOINT_LABEL = 'after-step-1';

/** 会话 id（显式传入 `runTask`，让检查点与事件流绑定同一个会话）。 */
const SESSION_ID = 'sess-d1-request-hash';

/** 确定性用量：`model` 事件只在模型上报 usage 时落盘，而 requestHash 随它一起落。 */
const PROBE_USAGE: ModelUsage = {
  promptTokens: 24,
  completionTokens: 8,
  totalTokens: 32,
};

/** 探针工具：第二步之前唯一发生的副作用（成功、无随机源）。 */
class ProbeToolPort implements ToolPort {
  /** 端口名。 */
  public readonly name = 'probe-tools';

  /**
   * 可见工具表（单工具，顺序固定）。
   * @returns 工具定义。
   */
  public list(): readonly ToolDefinition[] {
    return [
      {
        name: 'probe_note',
        description: '记录一条确定性笔记',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
      },
    ];
  }

  /**
   * 执行笔记（回声，无外部状态）。
   * @param call 模型发起的调用。
   * @param _context 工具上下文（本工具不使用）。
   * @returns 回显结果。
   */
  public async execute(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    return {
      callId: call.id,
      ok: true,
      output: `noted: ${String(call.arguments['text'] ?? '')}`,
    };
  }
}

/**
 * 确定性两步脚本模型：第一步发起一次工具调用，其后一律收敛为文本。
 *
 * 它同时是**记录器**：每个主循环请求（`tools` 非空）的 prompt 哈希与请求体都留在这里，
 * 供判据与历史值比对。辅助请求（`tools` 为空，如收尾兜底/记忆蒸馏）不参与计数。
 */
class ProbeModel implements ModelPort {
  /** 适配器名。 */
  public readonly name = 'probe';
  /** 主循环请求的 prompt 哈希（按发出顺序）。 */
  public readonly hashes: string[] = [];
  /** 主循环请求本体（按发出顺序；变异判据用它改一个字）。 */
  public readonly requests: ModelRequest[] = [];
  /** 主循环请求计数（第一步 = 1）。 */
  private mainCalls = 0;
  /** 每个主循环请求发出前的回调（用于在两步之间落检查点）。 */
  private readonly onMainRequest: (request: ModelRequest, index: number) => Promise<void>;

  /**
   * @param onMainRequest 主循环请求发出前的回调（默认什么都不做）。
   */
  public constructor(onMainRequest?: (request: ModelRequest, index: number) => Promise<void>) {
    this.onMainRequest = onMainRequest ?? (async () => {});
  }

  /**
   * 生成响应（第一步 = 工具调用；其后 = 文本）。
   * @param request 模型请求。
   * @returns 确定性输出（带固定 usage，保证 `model` 事件落盘）。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    if (request.tools.length === 0) {
      return { text: '辅助调用完成', usage: PROBE_USAGE };
    }
    this.mainCalls += 1;
    this.requests.push(request);
    this.hashes.push(fingerprint.of(request));
    await this.onMainRequest(request, this.mainCalls);
    if (this.mainCalls === 1) {
      return {
        toolCalls: [{ id: 'probe-call-1', name: 'probe_note', arguments: { text: '第一步的笔记' } }],
        usage: PROBE_USAGE,
      };
    }
    return { text: '两步完成：笔记已记录', usage: PROBE_USAGE };
  }
}

/**
 * 从事件流读 `model` 事件上落盘的 requestHash（可观测事实面）。
 * @param events 会话事件（落盘或内存事件流）。
 * @returns 按事件顺序排列的 requestHash 列表。
 */
const requestHashesOf = (events: readonly SessionEvent[]): string[] => {
  const hashes: string[] = [];
  for (const event of events) {
    if (event.type !== 'model') continue;
    const payload = event.payload as { readonly requestHash?: unknown } | null;
    const hash = payload?.requestHash;
    if (typeof hash === 'string') {
      hashes.push(hash);
    }
  }
  return hashes;
};

/**
 * 在**回滚后的会话**上重跑那一步（生产装配，不经 `Agent` 的回合开场——那里会追加一条
 * 新的 user 事件，回滚点上的请求就不再是「当时那次」了）。
 * @param runtime 运行时组合根（与首跑同一个）。
 * @param storage 存储端口（已含回滚后的截断事件流）。
 * @param workspaceRoot 工作区根。
 * @returns 无返回值；重放发出的请求由注入的 `ProbeModel` 记录。
 */
const replayRolledBackStep = async (
  runtime: AttestRuntime,
  storage: MemoryStorage,
  workspaceRoot: string,
): Promise<void> => {
  const eventLog = new AppendOnlyEventLog();
  eventLog.hydrate(await storage.load(SESSION_ID));
  const recorder = new SessionRecorder(eventLog, new SilentEventPort(), SESSION_ID);
  const persister = new EventPersister(storage, SESSION_ID, () => eventLog.all(), {
    batchDelayMs: 0,
  });
  const runner = AgentStepAssembler.assemble(
    {
      runtime,
      capflowAssessor: undefined,
      calibration: new TokenEstimatorCalibrator(),
      calibrationUnitsJournal: new CalibrationUnitsJournal(),
      // 与 Agent 的常驻装配依赖同源，回放侧不另立口径。
      // 阶段4-d-5：fromProcess/env 必填，测试显式传进程环境表。
      repoMapEnabled: runtimePolicyResolver.resolve(process.env).repoMapEnabled,
      reviewBlock: runtimePolicyResolver.resolve(process.env).reviewBlock,
      autoCheckpoints: new CheckpointManager(storage, { workspaceRoot }),
      longHorizon: new LongHorizonCoordinator({ workspaceRoot, env: process.env }),
      steering: new SteeringQueue(),
    },
    {
      recorder,
      signal: new CancellationToken().toAbortSignal(),
      persister,
      reasoningEffort: undefined,
      policySnapshotHash: 'replay-policy',
      effectJournal: undefined,
      authorizationLedger: undefined,
    },
  );
  await runner.run({ sessionId: SESSION_ID, workspaceRoot });
  persister.dispose();
};

// 条件跳过：本机无 git 时无法回滚到检查点。
test.skipIf(!gitAvailable)('回滚到检查点后重跑同一步：新 requestHash 与历史逐字节等价（R10/D1）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-request-hash-'));
  const checkpointState = mkdtempSync(join(tmpdir(), 'attestkern-request-hash-state-'));
  try {
    // R11/B3 双等价：同一回滚里文件与请求都要恢复，因此工作区必须是 git 仓库。
    const git = (args: readonly string[]): void => {
      execFileSync(
        'git',
        ['-c', 'user.email=test@attestkern.local', '-c', 'user.name=attestkern-test', '-c', 'commit.gpgsign=false', ...args],
        {
          cwd: workspaceRoot,
          stdio: 'ignore',
          env: {
            ...process.env,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
          },
        },
      );
    };
    git(['init', '-q']);
    writeFileSync(join(workspaceRoot, 'artifact.txt'), 'base', 'utf8');
    git(['add', '-A']);
    git(['commit', '-q', '--no-verify', '-m', 'base']);
    writeFileSync(join(workspaceRoot, 'artifact.txt'), 'snapshot-value', 'utf8');

    const storage = new MemoryStorage();
    const checkpoints = new CheckpointManager(storage, {
      workspaceRoot,
      snapshotter: new GitWorkspaceSnapshot(),
      stateDir: checkpointState,
    });
    const probe = new ProbeModel(async (_request, index) => {
      // 第一步结束、第二步请求发出前：事件流已含该步全部事实（model 用量 + tool_call +
      // tool_result），正是「下一次请求」的上下文基座——检查点必须落在这一刻。
      if (index === 2) {
        await checkpoints.snapshot(SESSION_ID, CHECKPOINT_LABEL);
      }
    });
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 4,
      model: probe,
      storage,
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      // ProbeToolPort 仅回显文本，宿主为这一种只读调用提供独立的空写集证明。
      sandbox: Object.assign(new PassthroughSandbox(), {
        observeExtensionWrites: ({ toolName }: { toolName: string }) => toolName === 'probe_note'
          ? { candidates: [], observed: () => [] } : undefined,
      }),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools: new ProbeToolPort(),
    });
    const runtime = await Runtime.createRuntime(config);
    const result = await new Agent(runtime).runTask(
      '先记一条笔记，然后收尾',
      undefined,
      undefined,
      SESSION_ID,
    );

    // 1) 确定性脚本恰好两步主循环请求，且每步的指纹都已落进 model 事件。
    assert.equal(probe.hashes.length, 2, '两步脚本应恰好发出两个主循环请求');
    const firstHash = probe.hashes[0];
    const secondHash = probe.hashes[1];
    assert.ok(firstHash !== undefined && secondHash !== undefined, '两步都必须有 requestHash');
    assert.match(firstHash, /^[0-9a-f]{64}$/u, 'requestHash 是 sha256 十六进制');
    const persistedHashes = requestHashesOf(await storage.load(SESSION_ID));
    assert.deepEqual(
      persistedHashes,
      [firstHash, secondHash],
      'model 事件落盘的 requestHash 必须与模型实际收到的请求同源（逐条对齐）',
    );

    // 2) 回到第一步之后的检查点：磁盘事件流被截断到快照。
    writeFileSync(join(workspaceRoot, 'artifact.txt'), 'corrupted-after-checkpoint', 'utf8');
    const userEdit = await checkpoints.preview(SESSION_ID, CHECKPOINT_LABEL);
    assert.equal(userEdit.previewId, undefined);
    await assert.rejects(checkpoints.rollback(SESSION_ID, CHECKPOINT_LABEL), { code: 'CONFLICT' });
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const history = await storage.load(SESSION_ID);
    await storage.save(SESSION_ID, [...history, {
      id: 'controlled-write', sessionId: SESSION_ID, timestamp: 't', type: 'turn_verification',
      seq: history.length + 1, payload: { schemaVersion: 1, turnId: 'fixture', phase: 'returned', changes: [{
        path: 'artifact.txt', before: hash('snapshot-value'), after: hash('corrupted-after-checkpoint'),
      }] },
    }]);
    const preview = await checkpoints.preview(SESSION_ID, CHECKPOINT_LABEL);
    assert.equal(preview.history, 'prefix');
    assert.ok(preview.entries.some(item => item.path === 'artifact.txt' && item.action === 'would-write'));
    assert.ok(preview.previewId);
    const meta = await checkpoints.rollback(SESSION_ID, CHECKPOINT_LABEL, preview.previewId);
    assert.equal(meta.label, CHECKPOINT_LABEL);
    assert.equal(
      readFileSync(join(workspaceRoot, 'artifact.txt'), 'utf8'),
      'snapshot-value',
      '同一次回滚里文件也要恢复到快照时刻',
    );
    const rolledBack = await storage.load(SESSION_ID);
    assert.equal(
      rolledBack.length,
      meta.eventCount,
      `回滚后事件流必须截断到快照（${String(meta.eventCount)} 条）`,
    );
    assert.ok(
      rolledBack.length < result.events.length,
      '回滚必须真的丢掉第二步之后的事件（否则判据不是「回滚后」）',
    );

    // 3) 在回滚后的会话上重跑那一步：新请求的 prompt 指纹必须与历史第二步逐字节等价。
    await replayRolledBackStep(runtime, storage, workspaceRoot);
    const replayHash = probe.hashes[2];
    const replayedRequest = probe.requests[2];
    const historicalRequest = probe.requests[1];
    assert.ok(replayHash !== undefined, '回放必须发出一次主循环请求');
    assert.ok(replayedRequest !== undefined && historicalRequest !== undefined);
    assert.equal(
      replayHash,
      secondHash,
      '回滚后重跑同一步的 requestHash 必须与历史逐字节等价（R10/D1 判据）',
    );
    assert.ok(
      fingerprint.same(replayedRequest, historicalRequest),
      '规范字节串也必须相等（判据不依赖哈希抗碰撞假设）',
    );
    assert.notEqual(replayHash, firstHash, '回放请求是第二步的上下文，不得退化成第一步');

    // 4) 变异：把重放请求的一条消息改一个字 ⇒ 判据必须变红。
    const target = replayedRequest.messages[0];
    assert.ok(target !== undefined, '重放请求必须至少有一条消息');
    const mutated: ModelRequest = {
      ...replayedRequest,
      messages: replayedRequest.messages.map((message, index) =>
        index === 0 ? { ...message, content: `${target.content}改` } : message,
      ),
    };
    assert.equal(
      fingerprint.same(replayedRequest, mutated),
      false,
      '变异：回滚后改了一个字，same 必须为 false',
    );
    assert.notEqual(
      fingerprint.of(mutated),
      replayHash,
      '变异：回滚后改了一个字，requestHash 必须变',
    );
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(checkpointState, { recursive: true, force: true });
  }
});

test('ModelRequestFingerprint：键序/实例无关、易变旋钮不入哈希、tools 与 messages 都算数', () => {
  const request: ModelRequest = {
    messages: [{ role: 'user', content: '同一个请求' }],
    tools: [
      {
        name: 'probe_note',
        description: '记录一条确定性笔记',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string' }, count: { type: 'number' } },
          required: ['text'],
        },
      },
    ],
  };
  // 正对照：同一逻辑请求的另一种写法（字段书写顺序不同、全新对象实例）必须等价。
  const rewritten: ModelRequest = {
    tools: [
      {
        parameters: {
          required: ['text'],
          properties: { count: { type: 'number' }, text: { type: 'string' } },
          type: 'object',
        },
        description: '记录一条确定性笔记',
        name: 'probe_note',
      },
    ],
    messages: [{ content: '同一个请求', role: 'user' }],
  };
  assert.equal(fingerprint.of(request), fingerprint.of(rewritten), '键序无关');
  assert.equal(fingerprint.same(request, rewritten), true, '正对照：等价请求不得误报');
  // 易变/采样旋钮不在 prompt 字节里，改它们不改指纹。
  const retuned: ModelRequest = {
    ...request,
    temperature: 0,
    maxOutputTokens: 4096,
    reasoningEffort: 'high',
  };
  assert.equal(
    fingerprint.of(retuned),
    fingerprint.of(request),
    'temperature/maxOutputTokens/reasoningEffort 不属于 prompt 字节',
  );
  // 变异 ①：一条消息改一个字。
  const mutatedMessage: ModelRequest = {
    ...request,
    messages: [{ role: 'user', content: '同一个请求。' }],
  };
  assert.equal(fingerprint.same(request, mutatedMessage), false, '消息改一个字必须判不等');
  // 变异 ②：tools 也必须入哈希（只哈希 messages 的实现会在这里漏判）。
  const mutatedTool: ModelRequest = {
    ...request,
    tools: [{ ...(request.tools[0] as ToolDefinition), description: '记录一条确定性笔记本' }],
  };
  assert.equal(fingerprint.same(request, mutatedTool), false, '工具描述改一个字必须判不等');
});

