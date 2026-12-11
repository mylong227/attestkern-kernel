/**
 * 风格门禁的 `.mjs` 覆盖：`src` 下不可信插件宿主（pluginWorkerMain.mjs）也必须受
 * `function` 规则约束——此前 `style:check` 只扫描 `src` 下的 `.ts`。
 *
 * 用子进程跑 CLI（不在测试进程里 import scripts：脚本层不参与 tests 的严格 tsconfig）。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/styleCheck.ts', import.meta.url));

test('src 下的 .mjs 与 .ts 同受 function 规则约束', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-style-mjs-'));
  try {
    for (const dir of ['src', 'scripts', 'tests', 'examples']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'src', 'bad.mjs'), 'function run() { return 1; }\nexport default run;\n');
    writeFileSync(join(root, 'src', 'good.mjs'), 'const run = () => 1;\nexport default run;\n');

    const result = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    assert.equal(result.status, 1, `含 function 声明的 .mjs 必须让门禁变红：${output}`);
    assert.match(output, /src\/bad\.mjs/u);
    assert.doesNotMatch(output, /src\/good\.mjs/u, '箭头函数写法不得误报');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
