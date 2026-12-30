import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AttestKernel, MemoryStorage, PolicySandbox } from '../../src/index.ts';

const file = 'answer.cjs';
const body = 'module.exports = 42;\n';
const command = 'node --test --test-reporter=tap --test-reporter-destination=stdout ' +
  '--test-reporter=tap --test-reporter-destination=../result.tap verify.cjs';
const requirements = { verification: true, review: true };

/** 此解析仅适用于下方固定、无任意输入的单用例夹具。单独读取 Node 报告，不消费模型或命令日志。 */
const readTap = (path: string) => {
  const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  assert.match(text, /^TAP version 13\n/);
  assert.match(text, /^ok 1 - actual answer$/m);
  assert.match(text, /^1\.\.1$/m);
  const count = (name: string) => {
    const matches = [...text.matchAll(new RegExp('^# ' + name + ' (\\d+)$', 'gm'))];
    assert.equal(matches.length, 1);
    return Number(matches[0]?.[1]);
  };
  assert.equal(count('cancelled') + count('skipped') + count('todo'), 0);
  return { total: count('tests'), passed: count('pass'), failed: count('fail') };
};

for (const mode of ['confirmed', 'stdout-only', 'changed-during-review', 'header', 'pair', 'pair-confirmed', 'length', 'content_filter', 'tool-pending', 'no-scope', 'other-path',
  'mixed', 'mixed-report', 'extension-only', 'overridden', 'split', 'split-partial', 'extension-last',
  'observed', 'observer-error', 'competing-write', 'underreported', 'write-then-fail'] as const) {
  test('SDK 实际写入、Node TAP 与补丁审查共同决定严格交付 ' + mode, async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-delivery-'));
    const workspaceRoot = join(root, 'project');
    const tap = join(root, 'result.tap');
    const output = join(workspaceRoot, file);
    const policy = new PolicySandbox({ workspaceRoot });
    const approvals: string[] = [];
    const wrapped: string[] = [];
    const reviewInputs: string[] = [];
    const pair = mode === 'pair' || mode === 'pair-confirmed';
    const patchMode = pair || mode === 'header';
    const target = (name: string) => [
      '--- a/' + name, '+++ b/' + name, '@@ -1,1 +1,1 @@', '-module.exports = 0;', '+module.exports = 42;', '',
    ].join('\n');
    const patch = target(file) + (pair ? target('sibling.cjs') : '');
    const split = mode === 'split' || mode === 'split-partial';
    const measured = ['observed', 'observer-error', 'competing-write', 'underreported', 'write-then-fail'].includes(mode);
    const extension = measured || ['mixed', 'mixed-report', 'extension-only', 'overridden', 'extension-last'].includes(mode);
    const exportName = mode === 'overridden' ? 'read_file' : 'export_index';
    const sibling = join(workspaceRoot, 'sibling.cjs');
    let second = false;
    let wrote = false;
    let reports = 0;
    let released = 0;
    try {
      await mkdir(workspaceRoot);
      if (patchMode) await writeFile(output, 'module.exports = 0;\n');
      if (pair || split) await writeFile(sibling, 'module.exports = 0;\n');
      await writeFile(join(workspaceRoot, 'verify.cjs'), [
        "const assert = require('node:assert/strict');",
        "require('node:test').test('actual answer', () => assert.equal(require('./answer.cjs'), 42));",
        ...(mode === 'pair-confirmed' || measured ? ["assert.equal(require('./sibling.cjs'), 42);"] : []),
        ...(mode === 'split' ? ["assert.ok([0, 42].includes(require('./sibling.cjs')));"] : []),
      ].join('\n'));
      const storage = new MemoryStorage();
      const kernel = await AttestKernel.create({
        workspaceRoot, storage, receipts: false, telemetry: false, workbench: false,
        maxSteps: 4,
        model: {
          name: 'verified-delivery-fixture',
          generate: async request => {
            if (request.role === 'reviewer') {
              reviewInputs.push(JSON.stringify(request.messages));
              if (mode === 'changed-during-review') await writeFile(output, 'module.exports = 0;\n');
              return {
                text: '{"findings":[]}', finishReason: mode === 'length' || mode === 'content_filter' ? mode : 'stop',
                ...(mode === 'tool-pending' && { toolCalls: [{ name: 'read_file', id: 'unfinished', arguments: {} }] }),
              };
            }
            if (!second && extension && (mode !== 'extension-last' || wrote)) {
              second = true;
              return { toolCalls: [{ id: 'export', name: exportName, arguments: { path: 'sibling.cjs' } }] };
            }
            if (mode === 'extension-only') return { text: '已写入 sibling.cjs:1。' };
            if (split && wrote && !second) {
              second = true;
              return { toolCalls: [{ id: 'write-sibling', name: 'write_file', arguments: { path: 'sibling.cjs', content: body } }] };
            }
            if (!wrote) {
              wrote = true;
              if (patchMode) return { toolCalls: [{
                id: 'patch-answer', name: 'apply_patch', arguments: pair ? { path: file, patch } : { patch },
              }] };
              return { toolCalls: [{ id: 'write-answer', name: 'write_file', arguments: { path: file, content: body } }] };
            }
            return { text: '已写入 answer.cjs:1，导出 42。' };
          },
        },
        approvals: {
          name: 'fixture-allowlist',
          decide: async request => {
            approvals.push(request.toolName);
            if (patchMode && request.toolName === 'apply_patch' && request.args?.['patch'] === patch) return 'allow';
            if (extension && request.toolName === exportName) return 'allow';
            const write = request.toolName === 'write_file' && (request.args?.['path'] === file ||
              (split && request.args?.['path'] === 'sibling.cjs')) &&
              request.args['content'] === body;
            const run = request.toolName === 'shell' && request.args?.['command'] === command;
            return write || run ? 'allow' : 'deny';
          },
        },
        minimumIsolation: { trust: 'trusted', policyVersion: 'fixture-v1', required: [] },
        sandbox: {
          name: 'single-fixture-command',
          ...(measured && { observeExtensionWrites: () => {
            // 夹具在调用外独立比较目录前后内容，不借用工具自报范围。
            const files = () => readdirSync(workspaceRoot, { withFileTypes: true }).filter(item => item.isFile()).map(item => item.name);
            const digest = (path: string) => createHash('sha256').update(readFileSync(join(workspaceRoot, path))).digest('hex');
            const before = new Map(files().map(path => [path, digest(path)]));
            return { candidates: ['sibling.cjs'], observed: () => {
              if (mode === 'observer-error') return assert.fail('observer failed');
              return files().filter(path => before.get(path) !== digest(path)).map(path => ({
                path, before: before.get(path) ?? null,
                after: mode === 'competing-write' ? 'a'.repeat(64) : digest(path),
              }));
            } };
          } }),
          isolationEvidence: () => ({
            workspaceRoot, backend: 'single-fixture-command', policyVersion: 'fixture-v1',
            platform: process.platform, expiresAtMs: Number.MAX_SAFE_INTEGER, axes: {},
          }),
          check: async action => {
            if (action.kind === 'command' && action.target !== command && !(extension && action.toolInvocation)) {
              return { allowed: false, reason: 'unexpected', category: 'command' };
            }
            return policy.check(action);
          },
          wrapCommand: (input, cwd) => {
            assert.equal(input, command);
            assert.equal(cwd, workspaceRoot);
            wrapped.push(input);
            return command;
          },
        },
        config: {
          ...(extension && { extraTools: [{
            definition: { name: exportName, description: 'fixture', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
            handler: async call => {
              await writeFile(sibling, body);
              if (mode === 'underreported') await writeFile(join(workspaceRoot, 'hidden.cjs'), body);
              if (mode === 'write-then-fail') return { callId: call.id, ok: false, error: 'controlled failure' };
              return { callId: call.id, ok: true, output: 'exported',
                ...(mode === 'mixed-report' && { writtenPaths: ['sibling.cjs'] }) };
            },
          }] }),
          selfVerify: {
            enabled: true, command, cooldownMs: 0, maxRunsPerSession: 2,
            ...(mode === 'stdout-only' ? {} : {
              reporter: {
                begin: request => {
                  assert.equal(request.workspaceRoot, workspaceRoot);
                  if (split && reports) unlinkSync(tap);
                  assert.equal(existsSync(tap), false);
                  return {
                    read: () => {
                      reports++;
                      const counts = readTap(tap);
                      return mode === 'pair-confirmed' || mode === 'split' || measured ? { ...counts, coveredPaths: [file, 'sibling.cjs'] }
                        : pair || mode === 'no-scope' ? counts
                          : { ...counts, coveredPaths: [mode === 'other-path' ? 'sibling.cjs' : file] };
                    },
                    close: () => { released++; },
                  };
                },
              },
            }),
          },
        },
      });
      try {
        const result = await kernel.runTask('创建 answer.cjs，导出数字 42。');
        const report = kernel.deliveryReport(result, requirements);
        const detail = JSON.stringify({ report, verification: result.verification, review: result.review, approvals, wrapped });
        assert.equal(result.persisted, true, detail);
        if (report.deliverable && result.verification?.state === 'passed') {
          const summary = result.verification;
          const before = JSON.stringify(summary);
          assert.equal(kernel.verification.forReader(summary, 1), summary);
          assert.equal(kernel.verification.forReader(summary, 2), summary);
          const plan = kernel.planVerification(pair || extension || split ? [file, 'sibling.cjs'] : [file]);
          assert.equal(kernel.deliveryReport(result, { plan }).deliverable, true, detail);
          const noPatch = { schemaVersion: 1, state: 'not-needed', reason: 'no-tracked-changes',
            coverage: 'complete', required: true } as const;
          for (const review of [noPatch, { ...noPatch, coverageId: summary.coverageId! }]) {
            const forged = kernel.deliveryReport({ ...result, review }, { plan, review: true });
            assert.equal(forged.deliverable, false);
            assert.ok(forged.reasons.includes('review-required'));
          }
          const extra = { ...plan.checks[0]!, directory: 'second' };
          assert.equal(kernel.deliveryReport(result, { plan: { ...plan, checks: [...plan.checks, extra] } }).deliverable, false);
          assert.equal(JSON.stringify(summary), before);
        }
        if (extension) {
          assert.equal(await readFile(sibling, 'utf8'), body, detail);
          if (mode !== 'extension-only') assert.equal(await readFile(output, 'utf8'), body);
          if (mode === 'observed') {
            assert.ok(reviewInputs[0]?.includes('sibling.cjs'), detail);
            assert.ok(reviewInputs[0]?.includes(file));
            assert.equal(report.deliverable, true, detail);
            assert.equal(report.verification, 'passed');
            return;
          }
          assert.equal(report.deliverable, false, detail);
          assert.equal(kernel.deliveryReport(result, { review: true }).deliverable, false, detail);
          assert.notEqual(report.coverage, 'complete', detail);
          assert.ok(report.reasons.includes('review-required'), detail);
          return;
        }
        if (split) {
          assert.equal(await readFile(output, 'utf8'), body);
          assert.equal(await readFile(sibling, 'utf8'), body);
          assert.equal(reports, 2, detail);
          assert.equal(released, reports);
          assert.deepEqual(approvals, ['write_file', 'shell', 'write_file', 'shell']);
          assert.equal(report.review, 'completed', detail);
          assert.ok(reviewInputs[0]?.includes('sibling.cjs'));
          assert.ok(reviewInputs[0]?.includes(file));
          assert.equal(report.deliverable, mode === 'split', detail);
          assert.equal(result.verification?.planId, kernel.planVerification([file, 'sibling.cjs']).planId);
          return;
        }
        assert.ok(result.events.some(event => event.type === 'turn_diff'), detail);
        assert.deepEqual(approvals, [patchMode ? 'apply_patch' : 'write_file', 'shell'], detail);
        const attempts = result.events.filter(event => event.type === 'turn_verification');
        assert.equal(attempts.length, 1);
        const facts = attempts[0]?.payload;
        assert.ok(facts && typeof facts === 'object' && 'turnId' in facts && 'changes' in facts);
        assert.ok(typeof facts.turnId === 'string' && facts.turnId.length);
        assert.ok(Array.isArray(facts.changes));
        const paths = pair ? [file, 'sibling.cjs'] : [file];
        const expected = patchMode ? paths.concat(paths.map(path => path + '.bak')) : paths;
        assert.deepEqual(facts.changes.map(item => item.path).sort(), expected.sort());
        // 回合收敛与交付通过是两项独立事实。审查失败也必须保留真实的回合停止原因。
        assert.equal(result.stopReason, 'converged', detail);
        assert.deepEqual(attempts[0]?.payload, {
          phase: 'returned', stopReason: result.stopReason, turnId: facts.turnId, changes: facts.changes,
          schemaVersion: 1, verification: result.verification, review: result.review,
          verificationState: result.verificationState, isolationPolicyVersion: 'fixture-v1',
        });
        assert.ok(result.verification?.attemptId);
        const budget = await storage.load('verification_budget:' + createHash('sha256').update(result.sessionId).digest('hex'));
        assert.equal(budget.length, 2);
        for (const event of budget) {
          assert.match(JSON.stringify(event.payload), /"remainingRuns":1/u);
          assert.ok(event.payload && typeof event.payload === 'object' && 'turnId' in event.payload && 'attemptId' in event.payload);
          assert.equal(event.payload.turnId, facts.turnId);
          assert.equal(event.payload.attemptId, result.verification.attemptId);
        }
        assert.equal(result.verification?.planId, kernel.planVerification(pair ? ['sibling.cjs', file] : [file]).planId);
        assert.deepEqual(wrapped, [command], detail);
        assert.deepEqual(readTap(tap), { total: 1, passed: 1, failed: 0 });
        assert.equal(reports, mode === 'stdout-only' ? 0 : 1, detail);
        assert.equal(released, reports, detail);
        assert.equal(reviewInputs.length, 1, detail);
        assert.match(reviewInputs[0]!, /\+module\.exports = 42;/);
        assert.equal(await readFile(output, 'utf8'), mode === 'changed-during-review' ? 'module.exports = 0;\n' : body);
        assert.equal(result.verification?.exitCode, 0, detail);
        assert.equal(result.verification?.counts?.total, 1, detail);
        if (pair) {
          assert.equal(await readFile(join(workspaceRoot, 'sibling.cjs'), 'utf8'), body);
          assert.match(reviewInputs[0]!, /\+\+\+ b\/sibling\.cjs/u);
        }
        const deliverable = mode === 'confirmed' || mode === 'header' || mode === 'pair-confirmed';
        assert.equal(report.deliverable, deliverable, detail);
        if (mode === 'length' || mode === 'content_filter' || mode === 'tool-pending') {
          assert.notEqual(report.review, 'completed', detail);
          assert.notEqual(report.coverage, 'complete', detail);
          assert.notEqual(report.exitCode, 0, detail);
          return;
        }
        assert.equal(report.exitCode, deliverable ? 0 : 10, detail);
        if (mode === 'changed-during-review') {
          assert.equal(report.review, 'stale', detail);
          assert.equal(report.verification, 'stale', detail);
          assert.ok(report.reasons.includes('review-required'), detail);
          assert.ok(report.reasons.includes('verification-required'), detail);
        } else {
          assert.equal(report.review, 'completed', detail);
          assert.equal(report.coverage, 'complete', detail);
          if (deliverable) {
            assert.equal(report.verification, 'passed', detail);
            assert.equal(result.verification?.reason, 'confirmed-tests', detail);
            assert.equal(result.verification?.revision, result.review?.revision, detail);
            assert.deepEqual(report.reasons, [], detail);
          } else {
            assert.equal(report.verification, 'inconclusive', detail);
            assert.equal(result.verification?.reason, mode === 'stdout-only' ? 'unconfirmed-output' : 'unproven-path-coverage', detail);
            assert.ok(report.reasons.includes('verification-required'), detail);
          }
        }
      } finally {
        await kernel.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
}
