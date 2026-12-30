import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test, vi } from 'vitest';
import type { AgentPort } from '../../src/contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';
import type { AttestRuntime } from '../../src/contracts/ports/composition/attestRuntime.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import { WorkflowCompletion } from '../../src/foundation/workflowCompletion.ts';
import { WorkflowRunner } from '../../src/kernel/autonomy/workflowRunner.ts';
import { WorkflowRunLog } from '../../src/kernel/autonomy/workflowRunLog.ts';
import { WorkflowWriteTargets } from '../../src/kernel/autonomy/workflowRunner/workflowWriteTargets.ts';
import { RunWorkflowTool } from '../../src/kernel/autonomy/tools/workflow/runWorkflowTool.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';

const workspace = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-boundary-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

const result = (extra: Partial<AgentResult> = {}): AgentResult =>
  ({ sessionId: 'child', steps: 1, events: [], persisted: true, finalText: 'done', ...extra });

const portsFor = (workspaceRoot: string, run: (root: string, prompt: string) => Promise<AgentResult>) => {
  const children = new WeakMap<AttestRuntime, string>();
  const ports: Partial<SubagentExecutionPorts> = {
    workspaceRoot, maxSteps: 1,
    sandbox: { name: 'temporary-workspace', check: async () => ({ allowed: true }) },
    tools: { name: 'empty', list: () => [], execute: async () => assert.fail('unexpected tool') },
    childRuntime: {
      build: ports => {
        const runtime = {} as AttestRuntime;
        children.set(runtime, ports.workspaceRoot);
        return runtime;
      },
      createAgent: runtime => ({
        runTask: async (prompt: string) => run(children.get(runtime)!, prompt),
      }) as AgentPort,
    },
  };
  return ports as SubagentExecutionPorts;
};

test('写入范围无法证明互斥时禁止并发，包含根路径、目录联结及普通文件充当父级', () => {
  const parent = workspace();
  const root = join(parent, 'workspace');
  const external = join(parent, 'external');
  mkdirSync(root);
  mkdirSync(external);
  symlinkSync(external, join(root, 'out'), 'junction');
  writeFileSync(join(root, 'regular'), 'file');
  const targets = new WorkflowWriteTargets({ lstatSync, realpathSync });
  const task = (name: string) => ({ root, step: { id: name, prompt: 'write', tools: ['write_file'], writes: [name] } });
  for (const path of ['../x', 'a?b', 'a ', '.', 'out/x', 'regular/child']) {
    assert.equal(targets.canRunTogether([task('first'), task(path)]), false, path);
  }
  assert.equal(targets.canRunTogether([task('first'), task('first.bak')]), false);
  assert.equal(targets.canRunTogether([task('first'), task('second')]), true);
});

test('未绑定宿主时不明写范围串行，声明互斥的写入可以并行', async () => {
  const root = workspace();
  for (const declared of [false, true]) {
    let peak = 0;
    let active = 0;
    const ports = portsFor(root, async () => {
      peak = Math.max(peak, ++active);
      await new Promise<void>(resolve => setImmediate(resolve));
      active--;
      return result();
    });
    const steps = ['a', 'b'].map(id => ({
      id, prompt: id, ...(declared && { tools: ['write_file'], writes: [id] }),
    }));
    const report = await new WorkflowRunner(ports, { scheduling: 'levels' }, ports.childRuntime).run({ steps });
    assert.equal(report.ok, true);
    assert.equal(peak, declared ? 2 : 1);
  }
});

test('子任务验证失败且无法证明写入所有权时，公开工具列出保留文件和原因', async () => {
  const root = workspace();
  const ports = portsFor(root, async directory => {
    writeFileSync(join(directory, 'file'), 'external');
    return result({ verificationState: 'failed' });
  });
  const response = await new RunWorkflowTool(ports).handle({
    id: 'call', name: 'run_workflow', arguments: { spec: { steps: [
      { id: 'write', prompt: 'write', writes: ['file'], rollbackOnFailure: true },
    ] } },
  }, { sessionId: 'parent', workspaceRoot: root });
  assert.equal(response.ok, false);
  assert.match(response.error ?? '', /未回滚.*file（conflict）/);
  assert.equal(readFileSync(join(root, 'file'), 'utf8'), 'external');
  assert.equal(WorkflowCompletion.stateOf(result({
    verification: { schemaVersion: 1, source: 'turn-end', state: 'failed', reason: 'nonzero-exit' },
  })), 'failed');
});

test('通配写入没有可信产物版本，不得在恢复时复用旧成功', async () => {
  const root = workspace();
  const ports = portsFor(root, async () => result());
  const runner = new WorkflowRunner(ports, { persist: true }, ports.childRuntime);
  const first = await runner.run({ steps: [{ id: 'write', prompt: 'write', writes: ['*.ts'] }] });
  assert.equal(first.ok, true);
  const replay = await runner.resume(first.runId);
  assert.equal(replay.ok, false);
  assert.deepEqual(replay.resumed, []);
  assert.match(replay.steps[0]?.error ?? '', /核对/);
});

test.each([true, false])('挂起写步骤恢复时重新确认上游输入，缺少旧摘要时禁止静默重派 partial=%s', async partial => {
  const root = workspace();
  const log = new WorkflowRunLog(root);
  const runId = 'pending-change';
  log.create({ steps: [
    { id: 'read', prompt: 'read', tools: [] },
    { id: 'write', prompt: 'apply', writes: ['file'], dependsOn: ['read'] },
  ] }, runId, 1);
  log.appendStepStart(runId, 'write', 1);
  log.appendStepEnd(runId, { id: 'write', status: 'failed', steps: 1, durationMs: 1, attempt: 1,
    recovery: { sessionId: 'old-child', interrupted: true, persisted: true } });
  const ports = portsFor(root, async () => assert.fail('must use binding'));
  const calls: string[] = [];
  const runner = new WorkflowRunner(ports, {
    bindStep: step => ({
      workspaceRoot: root,
      execute: async () => {
        calls.push(step.id);
        return result({ truncated: partial });
      },
      recover: async sessionId => {
        calls.push(sessionId);
        return result();
      },
    }),
  }, ports.childRuntime);
  const report = await runner.resume(runId);
  assert.equal(report.ok, false);
  assert.deepEqual(calls, ['read']);
  const write = report.steps.find(step => step.id === 'write');
  assert.match(write?.error ?? '', partial ? /上游结果未确认/ : /输入已变化或无法核对/);
  if (partial) assert.equal(write?.recovery?.sessionId, 'old-child');
});

const gitWorkspace = () => {
  const parent = workspace();
  const root = join(parent, 'repo');
  mkdirSync(root);
  vi.stubEnv('ATTESTKERN_TMP_DIR', join(parent, 'temporary'));
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', timeout: 15_000 });
  git('init', '--quiet');
  git('config', 'core.hooksPath', join(parent, 'no-hooks'));
  git('config', 'core.safecrlf', 'false');
  writeFileSync(join(root, '.gitattributes'), 'file text eol=lf\n');
  writeFileSync(join(root, 'file'), 'base\n');
  git('add', '-A');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '--no-gpg-sign', '-m', 'base');
  return root;
};

test.each(['complete', 'unrecoverable', 'not-saved', 'empty'] as const)(
  '隔离工作流通过宿主交接补丁，活动父会话不会直接写入或交付 %s', async scenario => {
  const root = gitWorkspace();
  const storage = new MemoryStorage();
  if (scenario === 'unrecoverable') writeFileSync(join(root, '.attestkern'), 'occupied');
  if (scenario === 'not-saved') vi.spyOn(storage, 'append').mockRejectedValue(new Error('offline'));
  const ports = portsFor(root, async directory => {
    assert.notEqual(directory, root);
    if (scenario !== 'empty') writeFileSync(join(directory, 'file'), 'candidate\n');
    return result();
  });
  const response = await new RunWorkflowTool({
    ...ports, storage, requireParentVerification: true,
    sandbox: { ...ports.sandbox, rescope: () => ports.sandbox },
  }).handle({
    id: 'call', name: 'run_workflow', arguments: { isolate: true, spec: {
      steps: [{ id: 'a', prompt: 'edit' }],
    } },
  }, { sessionId: 'parent', workspaceRoot: root });
  assert.equal(readFileSync(join(root, 'file'), 'utf8'), 'base\n');
  assert.equal(response.ok, scenario === 'empty', response.error);
  if (scenario === 'empty') return;
  assert.match(response.error ?? '', /requires-verification/);
  assert.ok(response.error?.includes('（' + scenario + '）'), response.error);
  if (scenario !== 'complete') return;
  const id = /任务 ([\w-]+)（complete）/u.exec(response.error ?? '')?.[1];
  assert.ok(id, response.error);
  const events = await storage.load(id);
  const saved = events.at(-1)?.payload as { handoff: { release: string; parentSessionId: string; changes: { paths: string[] } } };
  assert.equal(saved.handoff.parentSessionId, 'parent');
  assert.equal(saved.handoff.release, 'released');
  assert.deepEqual(saved.handoff.changes.paths, ['file']);
}, 45_000);

test.each([true, false])('隔离子任务完成后仍需核对父树，公开工具提示保留补丁和实际状态 dirty=%s', async dirty => {
  const root = gitWorkspace();
  if (dirty) writeFileSync(join(root, 'external'), 'user edit');
  const ports = portsFor(root, async directory => {
    assert.notEqual(directory, root);
    // Git 会将候选 CRLF 规范化成 LF，父树应用后的字节与隔离工作树不一致。
    writeFileSync(join(directory, 'file'), 'candidate\r\n');
    return result();
  });
  const response = await new RunWorkflowTool(ports).handle({
    id: 'call', name: 'run_workflow', arguments: { isolate: true, spec: {
      steps: [{ id: 'a', prompt: 'edit' }],
    } },
  }, { sessionId: 'parent', workspaceRoot: root });
  assert.equal(response.ok, false);
  const error = response.error ?? '';
  assert.match(error, dirty ? /requires-verification/ : /verification-failed.*已应用/);
  assert.doesNotMatch(error, /可续跑/);
  const patch = /补丁已保留在 (.+?changes\.patch)/u.exec(error)?.[1];
  assert.ok(patch && existsSync(patch), error);
  assert.equal(readFileSync(join(root, 'file'), 'utf8'), dirty ? 'base\n' : 'candidate\n');
  if (dirty) assert.equal(readFileSync(join(root, 'external'), 'utf8'), 'user edit');
});
