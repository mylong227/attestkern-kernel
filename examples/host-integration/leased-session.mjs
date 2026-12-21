/**
 * 自定义存储的跨进程会话租约：tryAcquire(mkdir) + 续租心跳 + fencing。
 *
 * 仓库内先 `npm run build`，再 `node examples/host-integration/leased-session.mjs`。
 * 编排进程启动两个独立 Node 进程共享临时事件目录与锁目录：
 * 持有者在模型调用期间占租约；竞争者读历史之前即被 SESSION_BUSY 拒绝；
 * 持有者释放后，竞争者重试并续跑同一会话。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Agent, AutoApproval, ConfigFactory, JsonlStorage, PassthroughSandbox, Runtime, SilentEventPort,
} from '@attestkern/kernel';
import { FileSessionLease } from '@attestkern/kernel/embed';

const script = fileURLToPath(import.meta.url);
const SESSION = 'leased-orders';
const digest = (text) => createHash('sha256').update(text).digest('hex');

/** 宿主自有存储：事件走 JSONL；执行租约是可注入、可与普通写锁分离的端口。 */
class LeasedStore {
  constructor(inner, lease) {
    this.name = 'host-leased-jsonl';
    this.inner = inner;
    this.location = inner.location;
    this.atomicAppend = inner.atomicAppend;
    this.lease = lease;
  }

  save(id, events) { return this.inner.save(id, events); }
  load(id) { return this.inner.load(id); }
  append(id, events, fromCount) { return this.inner.append(id, events, fromCount); }
  listSessions() { return this.inner.listSessions(); }
  withSessionLock(id, operation) { return this.inner.withSessionLock(id, operation); }
  close() { /* JsonlStorage 无自有句柄；自建有句柄的后端由宿主负责关闭。 */ }

  /** 必须在读历史、调模型之前取得；同名会话的并发调用方立即得到 SESSION_BUSY。 */
  reserveCreation(sessionId, onLost) {
    return this.lease.reserveCreation(sessionId, onLost);
  }
}

/** 只用于证明模型直到 release 才返回；计数文件证明被拒绝的竞争者从未进入模型。 */
class HeldModel {
  constructor({ callsFile, readyFile, releaseFile, hold }) {
    this.name = 'held';
    this.callsFile = callsFile;
    this.readyFile = readyFile;
    this.releaseFile = releaseFile;
    this.hold = hold;
  }

  async generate() {
    appendFileSync(this.callsFile, `${process.pid}\n`);
    if (this.hold) {
      await writeFile(this.readyFile, 'holding\n');
      while (!existsSync(this.releaseFile)) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return { text: 'owner completed' };
    }
    return { text: 'contender completed' };
  }
}

/** 子进程：独立 Runtime；所有存储句柄与租约均由本进程释放。 */
class Child {
  constructor(env) {
    this.env = env;
  }

  async main(mode) {
    const root = this.env.ATTEST_LEASE_ROOT;
    assert.ok(root, '仅由编排进程启动');
    const workspaceRoot = join(root, 'workspace');
    const lease = new FileSessionLease((id) => join(root, 'locks', digest(id)));
    const store = new LeasedStore(new JsonlStorage(join(root, 'events')), lease);
    const model = new HeldModel({
      callsFile: `${this.env.ATTEST_LEASE_CALLS}-${mode}`,
      readyFile: this.env.ATTEST_LEASE_READY,
      releaseFile: this.env.ATTEST_LEASE_RELEASE,
      hold: mode === 'owner',
    });
    const config = ConfigFactory.build({
      workspaceRoot, maxSteps: 2, model, storage: store,
      events: new SilentEventPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
      riskAcknowledgement: 'unsafe-adapter-combination',
    });
    const runtime = await Runtime.createRuntime(config);
    try {
      const agent = new Agent(runtime);
      const result = mode === 'owner'
        ? await agent.runTask('first turn', undefined, undefined, SESSION)
        : await agent.resume(SESSION, 'second turn');
      console.log(result.finalText);
    } catch (error) {
      if (mode === 'blocked' && error?.code === 'SESSION_BUSY') {
        console.log('SESSION_BUSY');
        return;
      }
      throw error;
    } finally {
      await runtime.dispose?.();
    }
  }
}

class Harness {
  #launched = new Set();

  async launch(mode, env) {
    const child = spawn(process.execPath, [script, mode], {
      env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.#launched.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const code = await new Promise((resolve, rejectExit) => {
      const timer = setTimeout(() => {
        child.kill();
        rejectExit(new Error(`子进程 ${mode} 超时: ${stderr}`));
      }, 45_000);
      child.once('exit', (exitCode, signal) => {
        clearTimeout(timer);
        this.#launched.delete(child);
        resolve({ exitCode, signal });
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        this.#launched.delete(child);
        rejectExit(error);
      });
    });
    assert.equal(code.exitCode, 0, `子进程失败 ${mode}: ${stderr}\n${stdout}`);
    return { ...code, stdout, stderr };
  }

  async main() {
    const root = await mkdtemp(join(tmpdir(), 'attestkern-leased-example-'));
    const workspaceRoot = join(root, 'workspace');
    await mkdir(workspaceRoot, { recursive: true });
    const readyFile = join(root, 'ready');
    const releaseFile = join(root, 'release');
    const callsFile = join(root, 'calls');
    const env = {
      ATTEST_LEASE_ROOT: root,
      ATTEST_LEASE_READY: readyFile,
      ATTEST_LEASE_RELEASE: releaseFile,
      ATTEST_LEASE_CALLS: callsFile,
    };
    try {
      const owner = this.launch('owner', env);
      const deadline = Date.now() + 15_000;
      while (!existsSync(readyFile)) {
        if (Date.now() >= deadline) throw new Error('持有者未进入模型');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const blocked = await this.launch('blocked', env);
      assert.match(blocked.stdout, /SESSION_BUSY/u);
      assert.equal(existsSync(`${callsFile}-blocked`), false,
        '竞争者持有状态不明，绝不能已读历史或进入模型');
      console.log('[lease] second process rejected before model execution');
      await writeFile(releaseFile, 'release\n');
      const done = await owner;
      assert.match(done.stdout, /owner completed/u);
      const retried = await this.launch('retry', env);
      assert.match(retried.stdout, /contender completed/u);
      const ownerCalls = (await readFile(`${callsFile}-owner`, 'utf8')).trim().split('\n');
      const retryCalls = (await readFile(`${callsFile}-retry`, 'utf8')).trim().split('\n');
      assert.equal(ownerCalls.length, 1);
      assert.equal(retryCalls.length, 1);
      assert.equal(existsSync(`${callsFile}-blocked`), false);
      console.log('[lease] released; later process resumed the persisted session');
    } finally {
      for (const child of this.#launched) child.kill();
      this.#launched.clear();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }
}

const mode = process.argv[2];
if (mode === undefined) await new Harness().main();
else await new Child(process.env).main(mode);
