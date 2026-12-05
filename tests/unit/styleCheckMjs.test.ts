/**
 * 风格门禁的 `.mjs` 覆盖：`src` 下不可信插件宿主（pluginWorkerMain.mjs）也必须受
 * `function` 规则约束——此前 `style:check` 只扫描 `src` 下的 `.ts`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { StyleCheck } from '../../scripts/styleCheck.ts';

test('src 下的 .mjs 与 .ts 同受 function 规则约束', () => {
  const root = mkdtempSync(join(tmpdir(), 'omni-style-mjs-'));
  try {
    for (const dir of ['src', 'scripts', 'tests', 'examples']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'src', 'bad.mjs'), 'function run() { return 1; }\nexport default run;\n');
    writeFileSync(join(root, 'src', 'good.mjs'), 'const run = () => 1;\nexport default run;\n');

    const result = StyleCheck.scan(root);
    assert.equal(result.scanned.src, 2, '两个 .mjs 都必须进入扫描面');
    const violations = result.violations.filter((violation) => violation.file === 'src/bad.mjs');
    assert.equal(violations.length, 1, `bad.mjs 必须被检出：${JSON.stringify(result.violations)}`);
    assert.equal(violations[0]?.rule, 'function 声明');
    assert.equal(
      result.violations.some((violation) => violation.file === 'src/good.mjs'),
      false,
      '箭头函数写法不得误报',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
