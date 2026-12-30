/**
 * 工作流写步骤的宿主幂等协议：业务写入与回执同库提交，重跑前先核对。
 *
 * 仓库内先 `npm run build`，再 `node examples/host-integration/workflow-business-receipts.mjs`。
 * 示例用 node:sqlite 在宿主自己的表里模拟「订单 + 回执」同一事务提交。
 * 真实宿主应把宿主绑定里的执行器换成自己的 Agent/任务运行器，并保持账本语义不变。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, SilentEventPort,
} from '@attestkern/kernel';
import { WorkflowRunner } from '@attestkern/kernel/embed';

const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-business-workflow-'));
const dbPath = join(workspaceRoot, 'host-business.sqlite');
const config = ConfigFactory.build({
  workspaceRoot,
  maxSteps: 4,
  model: { name: 'unused-for-bound-steps', generate: async () => { throw new Error('默认模型不应执行'); } },
  storage: new MemoryStorage(),
  events: new SilentEventPort(),
  approvals: new AutoApproval(),
  sandbox: new PassthroughSandbox(),
  riskAcknowledgement: 'unsafe-adapter-combination',
});
// 工作流需要已装配的策略与执行器。本例只用宿主绑定，不启用原生执行器。
const ports = { ...config, native: undefined, authZenPolicy: config.authZenEvaluator };

/** 宿主业务账本：订单存在与“该幂等键已确认回执”只能同事务一起出现。 */
class HostReceipts {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS orders (order_id TEXT PRIMARY KEY, quantity INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (
        idempotency_key TEXT PRIMARY KEY,
        session_id TEXT NOT NULL UNIQUE,
        receipt_json TEXT NOT NULL
      );
    `);
  }

  close() { this.db.close(); }

  find(key) {
    const row = this.db.prepare('SELECT session_id, receipt_json FROM receipts WHERE idempotency_key = ?')
      .get(key);
    return row === undefined ? undefined : { sessionId: row.session_id, result: JSON.parse(row.receipt_json) };
  }

  findBySession(sessionId) {
    const row = this.db.prepare('SELECT receipt_json FROM receipts WHERE session_id = ?').get(sessionId);
    return row === undefined ? undefined : JSON.parse(row.receipt_json);
  }

  /** 同一事务写订单与回执；唯一键让重复提交变成读取已确认结果。 */
  create(key, orderId, receipt) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.find(key);
      if (existing !== undefined) {
        this.db.exec('COMMIT');
        return existing;
      }
      this.db.prepare('INSERT INTO orders (order_id, quantity) VALUES (?, ?)').run(orderId, 1);
      const sessionId = `order-session-${orderId}`;
      this.db.prepare('INSERT INTO receipts (idempotency_key, session_id, receipt_json) VALUES (?, ?, ?)')
        .run(key, sessionId, JSON.stringify(receipt));
      this.db.exec('COMMIT');
      return { sessionId, result: receipt };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  countOrders() {
    return Number(this.db.prepare('SELECT COUNT(*) AS count FROM orders').get().count);
  }
}

/** 结果必须是 AgentResult 形状；已确认的业务回执是持久化的，不再挂起。 */
class HostBinding {
  constructor(store, options = {}) {
    this.workspaceRoot = workspaceRoot;
    this.store = store;
    this.fault = options.fault ?? 'none';
    this.abortAfterReconcile = options.abortAfterReconcile;
    this.calls = { execute: 0, reconcile: 0, recover: 0 };
    this.keys = { execute: [], reconcile: [], recover: [] };
  }

  static confirmed(found) {
    return {
      sessionId: found.sessionId,
      finalText: found.result,
      steps: 1,
      events: [],
      persisted: true,
      interrupted: false,
    };
  }

  async execute(_prompt, signal, key) {
    signal.throwIfAborted();
    this.calls.execute += 1;
    this.keys.execute.push(key);
    const found = this.store.find(key);
    if (found !== undefined) return HostBinding.confirmed(found);
    if (this.fault === 'before-commit') {
      this.fault = 'none';
      throw new Error('模拟提交前失败（没有业务写入，也没有回执）');
    }
    const orderId = `ord-${key.slice(0, 16)}`;
    const receipt = `created ${orderId}`;
    const committed = this.store.create(key, orderId, receipt);
    if (this.fault === 'lost-acknowledgement') {
      this.fault = 'none';
      throw new Error('模拟提交后回执丢失（订单与回执已在同一事务提交）');
    }
    if (this.fault === 'interrupted') {
      this.fault = 'none';
      return { ...HostBinding.confirmed(committed), interrupted: true };
    }
    return HostBinding.confirmed(committed);
  }

  async reconcile(_prompt, signal, key) {
    signal.throwIfAborted();
    this.calls.reconcile += 1;
    this.keys.reconcile.push(key);
    if (this.abortAfterReconcile !== undefined) this.abortAfterReconcile.abort('user');
    const found = this.store.find(key);
    if (found !== undefined) return HostBinding.confirmed(found);
    // 单事务且 receipts 主键缺失 ⇒ 可证明没有已提交订单，允许重试一次。
    return 'retry';
  }

  async recover(sessionId, signal) {
    signal.throwIfAborted();
    this.calls.recover += 1;
    this.keys.recover.push(sessionId);
    const found = this.store.findBySession(sessionId);
    if (found === undefined) throw new Error(`挂起会话 ${sessionId} 无已确认回执，禁止自动重跑`);
    return { sessionId, finalText: found, steps: 1, events: [], persisted: true, interrupted: false };
  }
}

const definition = (id, writes) => ({
  name: 'place-order',
  steps: [{ id, prompt: '为订单写入一条已付款发货记录', tools: ['write_file'], writes: [writes] }],
});
const runnerOf = (runId, binding, signal) => new WorkflowRunner(ports, {
  persist: true, runId, ...(signal === undefined ? {} : { signal }), bindStep: () => binding,
});
const stepOf = (result) => result.steps[0];
let store;

try {
  // 1) 写已提交但宿主没有收到返回：重开账本后走 reconcile，不再次下单。
  const lostRun = 'example-lost-ack';
  store = new HostReceipts(dbPath);
  const lostFirst = new HostBinding(store, { fault: 'lost-acknowledgement' });
  const lost = await runnerOf(lostRun, lostFirst).run(definition('create', 'order-lost.txt'));
  assert.equal(lost.ok, false);
  assert.equal(stepOf(lost).status, 'failed');
  assert.equal(lostFirst.calls.execute, 1);
  assert.equal(store.countOrders(), 1);
  store.close();

  store = new HostReceipts(dbPath);
  const lostRecovery = new HostBinding(store);
  const recovered = await runnerOf(lostRun, lostRecovery).resume(lostRun);
  assert.equal(recovered.ok, true);
  assert.match(stepOf(recovered).output, /^created ord-/u);
  assert.equal(lostRecovery.calls.execute, 0);
  assert.equal(lostRecovery.calls.reconcile, 1);
  assert.deepEqual(lostRecovery.keys.reconcile, lostFirst.keys.execute);
  assert.equal(store.countOrders(), 1);
  // 历史回执不能证明当前订单仍然有效。再次恢复仍要对账，不能重新下单。
  assert.equal((await runnerOf(lostRun, lostRecovery).resume(lostRun)).ok, true);
  assert.equal(lostRecovery.calls.reconcile, 2);
  assert.deepEqual(lostRecovery.keys.reconcile, [lostFirst.keys.execute[0], lostFirst.keys.execute[0]]);
  assert.equal(lostRecovery.calls.execute, 0);
  assert.equal(store.countOrders(), 1);
  console.log('[reconcile] lost acknowledgement confirmed from durable receipt; orders=1');

  // 2) 提交前失败：reconcile 能证明无副作用，返回 retry 后才执行一次。
  const retryRun = 'example-retry-once';
  const retryFirst = new HostBinding(store, { fault: 'before-commit' });
  const failed = await runnerOf(retryRun, retryFirst).run(definition('create', 'order-retry.txt'));
  assert.equal(failed.ok, false);
  assert.equal(store.countOrders(), 1);
  const retryHost = new HostBinding(store);
  const retried = await runnerOf(retryRun, retryHost).resume(retryRun);
  assert.equal(retried.ok, true);
  assert.equal(retryHost.calls.reconcile, 1);
  assert.equal(retryHost.calls.execute, 1);
  assert.deepEqual(retryHost.keys.execute, retryHost.keys.reconcile);
  assert.deepEqual(retryHost.keys.execute, retryFirst.keys.execute);
  assert.equal(store.countOrders(), 2);
  console.log('[retry] reconcile permitted one retry with the same idempotency key');

  // 3) 执行结果挂起：恢复路由是 recover(sessionId)，从同一账本取已确认结果。
  const pendingRun = 'example-interrupted';
  const pendingFirst = new HostBinding(store, { fault: 'interrupted' });
  const pending = await runnerOf(pendingRun, pendingFirst).run(definition('create', 'order-pending.txt'));
  assert.equal(pending.ok, false);
  const pendingSession = stepOf(pending).recovery?.sessionId;
  assert.ok(pendingSession);
  assert.equal(store.countOrders(), 3);
  const pendingRecover = new HostBinding(store);
  const resumed = await runnerOf(pendingRun, pendingRecover).resume(pendingRun);
  assert.equal(resumed.ok, true);
  assert.equal(pendingRecover.calls.recover, 1);
  assert.deepEqual(pendingRecover.keys.recover, [pendingSession]);
  assert.equal(pendingRecover.calls.execute, 0);
  assert.equal(pendingRecover.calls.reconcile, 0);
  assert.equal(store.countOrders(), 3);
  console.log('[recover] interrupted step resumed by its saved session id without executing again');

  // 4) 在核对期间取消：即使 reconcile 返回 retry，也不能进入 execute。
  const cancelRun = 'example-cancel-during-reconcile';
  const cancelFirst = new HostBinding(store, { fault: 'before-commit' });
  assert.equal((await runnerOf(cancelRun, cancelFirst).run(definition('create', 'order-cancel.txt'))).ok, false);
  const controller = new AbortController();
  const cancelHost = new HostBinding(store, { abortAfterReconcile: controller });
  const cancelled = await runnerOf(cancelRun, cancelHost, controller.signal).resume(cancelRun);
  assert.equal(cancelled.ok, false);
  assert.equal(cancelHost.calls.reconcile, 1);
  assert.equal(cancelHost.calls.execute, 0, '核对期间取消，即使 reconcile 放行 retry 也不得执行');
  assert.equal(store.countOrders(), 3, '取消后无新增业务订单');
  console.log('[cancel] cancellation during reconcile prevented execute even on retry');
} finally {
  store?.close();
  rmSync(workspaceRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
