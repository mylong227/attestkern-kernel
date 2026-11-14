/**
 * M73：`eval:inject` 的 CLI 级回填契约。
 *
 * 钉住三件事（真实模型回填的前置条件）：
 *  A. mock 档可复现落盘：四组行 + `modelCalls`（证明改写/精排真的被调用）；
 *  B. 未知 provider / 缺凭据 fail-closed（退出码 2，问题码机读，绝不回退 mock）；
 *  C. 真实档端点不可达 fail-closed（先探活，不把「静默回退 baseline」写进回填表）。
 *
 * 依赖 `dist/`（`npm run verify` 先 build；与 verifyBundleCli 同型）。
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/evalInject.mjs');

/** 去掉模型凭据，保证用例在「无密钥」环境语义下运行。 */
const sanitizedEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ['DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OLLAMA_API_KEY']) {
    delete env[key];
  }
  return env;
};

/** 跑 CLI，返回退出码与输出（不抛）。 */
const runCli = (
  args: readonly string[],
  env: NodeJS.ProcessEnv = sanitizedEnv(),
): { code: number; stderr: string; stdout: string } => {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stderr: '', stdout };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string; stdout?: string };
    return { code: failure.status ?? 1, stderr: failure.stderr ?? '', stdout: failure.stdout ?? '' };
  }
};

/** 异步跑 CLI（假端点在**同进程**时不能让 execFileSync 阻塞事件循环）。 */
const runCliAsync = async (
  args: readonly string[],
  env: NodeJS.ProcessEnv = sanitizedEnv(),
): Promise<{ code: number; stderr: string; stdout: string }> => {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env,
      timeout: 60_000,
    });
    return { code: 0, stderr, stdout };
  } catch (error) {
    const failure = error as { code?: number; stderr?: string; stdout?: string };
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stderr: failure.stderr ?? '',
      stdout: failure.stdout ?? '',
    };
  }
};

test('eval:inject mock 档：四组落盘 + modelCalls 证明改写/精排被调用', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omni-eval-inject-'));
  try {
    const outPath = join(dir, 'receipt.json');
    const result = runCli(['--cases', '4', '--out', outPath]);
    assert.equal(result.code, 0, `mock 档应通过：${result.stderr}`);
    const receipt = JSON.parse(readFileSync(outPath, 'utf8')) as {
      schema: string;
      meta: { runMode: string; cases: number; model: string };
      rows: { mode: string; recallAtK: number; mrr: number; modelCalls: number }[];
    };
    assert.equal(receipt.schema, 'omni-eval-inject/v1');
    assert.equal(receipt.meta.runMode, 'mock');
    assert.equal(receipt.meta.cases, 4);
    assert.deepEqual(
      receipt.rows.map((row) => row.mode),
      ['off/off', 'rewriter', 'reranker', 'both'],
    );
    assert.deepEqual(
      receipt.rows.map((row) => row.modelCalls),
      [0, 4, 4, 8],
      '调用计数必须证明改写/精排真的被调用（质量数字饱和时这是唯一机制证据）',
    );
    for (const row of receipt.rows) {
      assert.ok(row.recallAtK >= 0 && row.recallAtK <= 1);
      assert.ok(row.mrr >= 0 && row.mrr <= 1);
    }
    assert.equal(receipt.meta.model, 'deterministic-eval-model');
    assert.equal(readFileSync(outPath, 'utf8').includes('apiKey'), false, '回执不得含凭据字段');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 起一个本地假 OpenAI 兼容端点（证明 real 档代码路径可跑通，不依赖外部凭据）。 */
const startFakeOpenAi = async (): Promise<{ server: Server; baseUrl: string }> => {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: { content: string }[];
      };
      const content = body.messages?.at(-1)?.content ?? '';
      const candidates = content.split('\n').filter((line) => /^\s*\d+\.\s/u.test(line)).length;
      const query = /当前查询：([\s\S]+)$/u.exec(content)?.[1]?.trim();
      const text =
        candidates > 0
          ? Array.from({ length: candidates }, (_, index) => String(index + 1)).join(' ')
          : (query ?? 'ok');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 'fake-completion',
          object: 'chat.completion',
          created: 0,
          model: 'fake-local',
          choices: [
            { index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('假端点未拿到端口');
  }
  return { server, baseUrl: `http://127.0.0.1:${String(address.port)}/v1` };
};

test('eval:inject 真实档：本地 OpenAI 兼容端点可跑通（runMode=real + 调用计数）', async () => {
  const { server, baseUrl } = await startFakeOpenAi();
  const dir = mkdtempSync(join(tmpdir(), 'omni-eval-inject-real-'));
  try {
    const outPath = join(dir, 'real.json');
    const result = await runCliAsync([
      '--provider',
      'ollama',
      '--model',
      'fake-local',
      '--base-url',
      baseUrl,
      '--cases',
      '2',
      '--out',
      outPath,
    ]);
    assert.equal(result.code, 0, `真实档假端点应通过：${result.stderr}`);
    const receipt = JSON.parse(readFileSync(outPath, 'utf8')) as {
      meta: { runMode: string; provider: string; model: string; adapter: string };
      rows: { mode: string; modelCalls: number }[];
    };
    assert.equal(receipt.meta.runMode, 'real');
    assert.equal(receipt.meta.provider, 'ollama');
    assert.equal(receipt.meta.model, 'fake-local');
    assert.equal(receipt.meta.adapter, 'openai');
    assert.deepEqual(
      receipt.rows.map((row) => row.modelCalls),
      [0, 2, 2, 4],
      '真实档的改写/精排也必须真的打到端点（不是回退 baseline）',
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('eval:inject 真实档：未知 provider / 缺凭据均 fail-closed（退出码 2）', () => {
  const unknown = runCli(['--provider', 'does-not-exist']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /MODEL_PROVIDER_UNKNOWN/u);

  const noKey = runCli(['--provider', 'deepseek']);
  assert.equal(noKey.code, 2);
  assert.match(noKey.stderr, /MODEL_API_KEY_MISSING/u);
  assert.match(noKey.stderr, /DEEPSEEK_API_KEY/u);
  assert.equal(noKey.stdout.includes('baseline'), false, '缺凭据不得产出看起来像真实数字的对比表');
});

test('eval:inject 真实档：端点不可达先探活，禁止静默回退 baseline', () => {
  const unreachable = runCli([
    '--provider',
    'ollama',
    '--base-url',
    'http://127.0.0.1:9/v1',
    '--model',
    'probe-only',
    '--cases',
    '1',
  ]);
  assert.equal(unreachable.code, 2);
  assert.match(unreachable.stderr, /MODEL_UNREACHABLE/u);
  assert.equal(unreachable.stdout.includes('baseline'), false);
});
