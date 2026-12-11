import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('reserves before fetch, caps output and keeps the cost bound across CLI processes', async () => {
  const calls: { max_tokens: number }[] = [];
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-cost-guard-'));
  const ledger = join(directory, 'cost.json');
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += String(part);
    calls.push(JSON.parse(body) as { max_tokens: number });
    response.setHeader('content-type', 'application/json');
    response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Missing test server address');
  const endpoint = `http://127.0.0.1:${address.port}/v1`;
  const preloader = new URL('../../scripts/eval/lib/modelBenchCostGuard.ts', import.meta.url).href;
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const request = `await fetch(process.env.BASE_URL+'/chat/completions',{method:'POST',body:JSON.stringify({model:'cost-guard-fixture',messages:[{role:'user',content:'hello'}],max_tokens:99})})`;
  const execute = (source: string): Promise<void> => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', preloader, '--input-type=module', '-'], {
      cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, BASE_URL: endpoint, MODEL: 'cost-guard-fixture', MODEL_BENCH_LEDGER: ledger,
        MODEL_BENCH_COST_PROFILE: JSON.stringify({ limitUsd: 0.00042, inputPer1M: 0.3,
          outputPer1M: 0.6, maxOutputTokens: 16 }) },
    });
    let errors = '';
    child.stderr.on('data', (part: Buffer) => { errors += part.toString(); });
    child.on('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(errors)));
    child.stdin.end(source);
  });
  try {
    await execute(`${request};`);
    await execute(`${request}; let blocked=false; try { ${request} } catch { blocked=true; }
      if (!blocked) throw new Error('Budget must reject before a third upstream call');
      let origin=false; try { await fetch('https://example.invalid'); } catch { origin=true; }
      if (!origin) throw new Error('Unpriced endpoint must be rejected');`);
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.max_tokens)).toEqual([16, 16]);
    const recorded = JSON.parse(readFileSync(ledger, 'utf8')) as {
      requests: number; conservativeReservedUpperUsd: number; notInvoice: boolean;
    };
    expect(recorded.requests).toBe(2);
    expect(recorded.conservativeReservedUpperUsd).toBeLessThanOrEqual(0.00042);
    expect(recorded.notInvoice).toBe(true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
