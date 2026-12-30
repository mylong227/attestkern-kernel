/**
 * Offline smoke test after build: node examples/ci.mjs [--strict]
 *
 * In a trusted host, pass a dedicated AttestKernel instance with silent events,
 * no stdout live view, and your normal approval, sandbox and storage policies.
 * The host owns that instance, submits once, and closes it before the final line.
 *
 *   process.exitCode = await new CiHost(kernel).run(prompt, { strict: true, signal })
 *
 * Each NDJSON line carries schemaVersion, sessionId, seq, type, mode and strict.
 * Missing completion means unknown outcome. Look up sessionId before any retry.
 * 0 delivered, 10 incomplete, 20 failed, 30 denied, 40 stopped, 50 reconcile,
 * 60 invalid request, incompatible report or host failure.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const actions = new Map([
  [0, 'none'], [10, 'inspect-missing-evidence'], [20, 'inspect-failures'],
  [30, 'inspect-policy'], [40, 'inspect-session'], [50, 'reconcile-session'], [60, 'inspect-host'],
]);
const reasons = new Set([
  'not-saved', 'persistence-unknown', 'suspended', 'stopped', 'verification-denied',
  'tests-failed', 'blocking-findings', 'gate-failed', 'truncated', 'verification-required',
  'review-required', 'unverified', 'incomplete',
]);

export class CiHost {
  #kernel;
  #output;
  #diagnostics;
  #sessionId = randomUUID();
  #demo = false;
  #used = false;
  #phase = 'not-dispatched';
  #disconnected = false;
  #stopped = false;
  #pending;
  #cancelFailed = false;
  #writeTimeout;

  constructor(kernel, { output = process.stdout, diagnostics = process.stderr, writeTimeoutMs = 5000 } = {}) {
    this.#kernel = kernel;
    this.#output = output;
    this.#diagnostics = diagnostics;
    this.#writeTimeout = writeTimeoutMs;
  }

  /** The demo never uses the caller's worktree, credentials or a command tool. */
  static async demo(sdk, options = {}) {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-ci-'));
    try {
      const kernel = await sdk.AttestKernel.create({
        workspaceRoot, maxSteps: 2, receipts: false, workbench: false, telemetry: false,
        model: { name: 'mock-ci', generate: async () => ({ text: 'Offline mock response.' }) },
        storage: new sdk.MemoryStorage(), approvals: new sdk.DenyApproval(),
        sandbox: new sdk.PolicySandbox({ workspaceRoot, allowCommands: false }),
        config: {
          events: new sdk.SilentEventPort(),
          live: { name: 'ci-silent', onToolInput: () => undefined },
          selfVerify: { enabled: false },
        },
      });
      const host = new CiHost(kernel, options);
      host.#demo = true;
      return await host.run('Answer without tools.', { signal: options.signal, strict: options.strict ?? false });
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }

  /** A dropped connection is never permission to submit another run. */
  async run(prompt, { strict = true, signal } = {}) {
    if (this.#used) return 60;
    this.#used = true;
    const cancel = () => this.#stop('user');
    const disconnect = () => {
      this.#disconnected = true;
      this.#pending?.(false);
      this.#stop('shutdown');
    };
    this.#output.on('error', disconnect);
    this.#output.on('close', disconnect);
    signal?.addEventListener('abort', cancel, { once: true });
    let outcome;
    try {
      try {
        if (typeof strict !== 'boolean' || typeof prompt !== 'string' || !prompt.trim()
          || !Number.isSafeInteger(this.#writeTimeout) || this.#writeTimeout < 1 || this.#writeTimeout > 2_147_483_647) {
          this.#diagnostics.write('ci: invalid-request\n');
          return 60;
        }
        if (!await this.#emit('started', strict)) return 50;
        if (signal?.aborted || this.#stopped) {
          outcome = this.#failure(40, 'stopped');
        } else if (!this.#disconnected) {
          this.#phase = 'submitted';
          const result = await this.#kernel.runTask(prompt, undefined, undefined, this.#sessionId);
          this.#phase = 'returned';
          const report = this.#kernel.deliveryReport(result, { verification: strict, review: strict });
          outcome = this.#project(report, strict);
        }
      } catch {
        outcome = this.#stopped ? this.#failure(40, 'stopped') : this.#failure(60, 'host-failed');
      } finally {
        try {
          await this.#kernel.close();
        } catch {
          outcome = this.#unconfirmed(outcome, 'close-failed');
        }
      }
      if (this.#disconnected) return 50;
      if (this.#cancelFailed) outcome = this.#unconfirmed(outcome, 'cancel-unconfirmed');
      if (this.#stopped && outcome.exitCode === 0) outcome = this.#failure(40, 'stopped');
      if (outcome.exitCode !== 0) this.#diagnostics.write('ci: ' + outcome.reasons[0] + '\n');
      const sent = await this.#emit('completed', strict, {
        ...outcome, phase: this.#phase, nextAction: actions.get(outcome.exitCode),
      });
      return sent ? outcome.exitCode : 50;
    } finally {
      signal?.removeEventListener('abort', cancel);
      this.#output.off('error', disconnect);
      this.#output.off('close', disconnect);
    }
  }

  #stop(reason) {
    if (this.#stopped || this.#phase === 'returned') return;
    this.#stopped = true;
    if (this.#phase === 'submitted') {
      try {
        this.#kernel.cancel(reason, this.#sessionId);
      } catch {
        this.#cancelFailed = true;
      }
    }
  }

  #unconfirmed(outcome, reason) {
    return { ...outcome, exitCode: 50, deliverable: false, reasons: [...(outcome?.reasons ?? []), reason] };
  }

  #failure(exitCode, reason) {
    return { exitCode, deliverable: false, reasons: [reason] };
  }

  /** Project only bounded protocol enums, never prompt text, event bodies or error messages. */
  #project(report, strict) {
    const valid = report?.schemaVersion === 1 && report.sessionId === this.#sessionId
      && actions.has(report.exitCode) && report.deliverable === (report.exitCode === 0)
      && Array.isArray(report.reasons) && report.reasons.length <= reasons.size
      && (report.reasons.length === 0) === report.deliverable
      && report.reasons.every(reason => reasons.has(reason))
      && [true, false, null].includes(report.persisted)
      && ['error', 'not-evaluated'].includes(report.certificate)
      && ['unknown', 'not-run', 'inconclusive', 'failed', 'passed', 'stale', 'cancelled'].includes(report.verification)
      && ['unknown', 'not-needed', 'skipped', 'partial', 'completed', 'findings', 'error', 'stale'].includes(report.review)
      && ['unknown', 'complete', 'partial'].includes(report.coverage);
    if (!valid) return this.#failure(60, 'invalid-report');
    if (report.deliverable && (report.persisted !== true
      || ['failed', 'cancelled'].includes(report.verification)
      || (strict && (report.verification !== 'passed' || report.coverage !== 'complete'
        || !['not-needed', 'completed', 'findings'].includes(report.review))))) {
      return this.#failure(60, 'invalid-report');
    }
    return {
      exitCode: report.exitCode, deliverable: report.deliverable, reasons: [...report.reasons],
      persisted: report.persisted, verification: report.verification, review: report.review,
      coverage: report.coverage, certificate: report.certificate,
    };
  }

  async #emit(type, strict, detail = {}) {
    if (this.#disconnected || this.#output.destroyed || this.#output.writableEnded) return false;
    const line = JSON.stringify({
      schemaVersion: 1, sessionId: this.#sessionId, seq: type === 'started' ? 1 : 2,
      type, mode: this.#demo ? 'mock' : 'host', strict, ...detail,
    });
    let deadline;
    try {
      return await new Promise(resolve => {
        this.#pending = resolve;
        deadline = setTimeout(() => resolve(false), this.#writeTimeout);
        this.#output.write(line + '\n', error => resolve(!error));
      });
    } catch {
      return false;
    } finally {
      clearTimeout(deadline);
      this.#pending = undefined;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const args = process.argv.slice(2);
    if (args.length === 0 || (args.length === 1 && args[0] === '--strict')) {
      process.exitCode = await CiHost.demo(await import('@attestkern/kernel'), {
        strict: args.length === 1, signal: controller.signal,
      });
    } else {
      process.stderr.write('usage: node examples/ci.mjs [--strict]\n');
      process.exitCode = 60;
    }
  } catch {
    process.stderr.write('ci: startup-or-cleanup-failed\n');
    process.exitCode = 60;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
