import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PublishCheck } from './publishCheck.ts';
import { NativeWindowsCheck } from './NativeWindowsCheck.ts';
import { NativeKernel } from '../src/kernel/native/nativeKernel.ts';
import { TokenEstimator, type TokenAccountableMessage } from '../src/kernel/context/tokenEstimator.ts';

export class NativeContractCheck {
  private constructor() {}
  public static async run(): Promise<void> {
    const native = new NativeKernel();
    assert.equal(native.available(), true, native.failureReason());
    assert.deepEqual(native.ping(), { ok: true, pong: true, native: true });
    NativeContractCheck.policy(native);
    NativeContractCheck.tokens(native);
    const root = mkdtempSync(join(tmpdir(), 'attestkern native 合同-'));
    try {
      NativeContractCheck.files(native, root);
      if (process.platform === 'win32') await NativeWindowsCheck.run(root);
    } catch (error) { console.error(error);throw error; } finally { native.setWorkspaceRoot(resolve(import.meta.dirname, '..'));assert.equal(realpathSync.native(native.getRoot()), realpathSync.native(resolve(import.meta.dirname, '..')));await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    console.log('[native:check] PASS: real Node-API, shared policy, 256 token cases, workspace boundaries' + (process.platform === 'win32' ? ', restricted writes/environment/process tree/output limits' : ''));
  }
  private static policy(native: NativeKernel): void {
    const root = resolve(import.meta.dirname, '..');
    PublishCheck.checkNative(root);
    const info = native.call('build.info');
    const hash = (file: string): string => createHash('sha256').update(readFileSync(join(root, file))).digest('hex');
    assert.equal(info.policySha256, hash('src/kernel/adapters/sandbox/dangerous-commands.json'));
    assert.equal(info.childEnvSha256, hash('defaults/child-process-environment.json'));
  }
  private static tokens(native: NativeKernel): void {
    const estimator = new TokenEstimator(0);
    const fragments = ['', 'ascii', '中文日本語한글', '🦀🚀', '\ud800', '\udfff', '\u0000', '\"\\\n'];
    for (let i = 0; i < 256; i += 1) {
      const content = (fragments[i % fragments.length] ?? '').repeat(i % 19);
      const message: TokenAccountableMessage = {
        content, reasoningContent: i % 2 ? 'reason 中文' : '',
        toolCalls: i % 3 ? [{ id: 'call', name: 'echo', arguments: { content, number: 1e20, nested: { two: 2, one: 1 } } }] : [],
        images: [{ url: 'https://example.invalid/图片', mediaType: 'image/png' }],
        files: [{ name: '中文.txt', mediaType: 'text/plain', url: 'file:///sample' }],
      };
      assert.equal(native.estimateTokens([message, { content: 'next' }]), estimator.estimateMessages([message, { content: 'next' }]), 'token case ' + i);
    }
  }
  private static files(native: NativeKernel, root: string): void {
    native.setWorkspaceRoot(root);
    assert.equal(realpathSync.native(native.getRoot()), realpathSync.native(root));
    assert.equal(native.toolsList().length, 7);
    const write = native.toolCall('fs.write_file', { path: 'hello.txt', content: '中文🦀' }, 'write');
    assert.equal(write.ok, true, write.output);
    // R10 起默认带行号 + 脚注（与 TS ReadFileTool.render 同口径）。
    assert.equal(
      native.toolCall('fs.read_file', { path: 'hello.txt' }, 'read').output,
      '1→中文🦀\n[hello.txt 共 1 行；本次返回 1-1]',
    );
    assert.equal(
      // numbered=false 只去行号前缀，脚注仍保留（TS render 口径）。
      native.toolCall('fs.read_file', { path: 'hello.txt', numbered: false }, 'read-raw').output,
      '中文🦀\n[hello.txt 共 1 行；本次返回 1-1]',
    );
    assert.equal(native.toolCall('fs.write_file', { path: '../escape.txt', content: 'bad' }, 'escape').ok, false);
    assert.equal(native.toolCall('fs.read_file', { path: '../escape.txt' }, 'escape-read').ok, false);
    assert.equal(native.toolCall('math.eval', { expression: '2*(3+4)' }, 'math').output, '14');
    assert.equal(native.toolCall('shell.run', { command: 'rm --recursive --force /' }, 'deny').rejected, true);
    native.sessionSubmit({ kind: 'userInput', text: 'hello' });
    assert.match(native.contextRender().context, /user: hello/u);
    assert.deepEqual(native.sessionOps(), []);
    assert.deepEqual(native.sessionSubmit({ kind: 'shutdown' }), [{ kind: 'shutdown' }]);
  }
}
await NativeContractCheck.run();
