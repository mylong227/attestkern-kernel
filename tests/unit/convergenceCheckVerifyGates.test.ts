/**
 * `verify.gates` / `verify.checks` 的判据：直连 `node <file>` / `npx` / `npm exec`
 * 必须计入，且 `node --experimental-transform-types scripts/x.ts` 也要识别。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** 门禁模块最小面。 */
interface ConvergenceModule {
  readonly ConvergenceCheck: {
    verifyGatesOf(root: string): number;
    verifyChecksOf(root: string): number;
  };
}

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 建一个只含 package.json 的临时项目根。 */
const fixtureRoot = (scripts: Readonly<Record<string, string>>): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-convergence-verify-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', scripts }));
  return root;
};

const load = async (): Promise<ConvergenceModule['ConvergenceCheck']> => {
  const module = await GateScriptLoader.load<ConvergenceModule>(REPO, 'scripts/convergenceCheck.ts');
  return module.ConvergenceCheck;
};

test('verify.gates：npm run 与 node/npx/npm exec 直连各算一道门禁', async () => {
  const root = fixtureRoot({
    verify:
      'npm run typecheck && node scripts/direct.ts && npx vitest run && npm exec -- vitest run',
    typecheck: 'npm run alpha && npm run beta',
    alpha: 'node scripts/alpha.ts',
    beta: 'npx tsc -p tsconfig.json',
  });
  const check = await load();
  assert.equal(check.verifyGatesOf(root), 4);
});

test('verify.checks：递归展开 npm run，直连命令各算一个叶子', async () => {
  const root = fixtureRoot({
    verify:
      'npm run typecheck && node scripts/direct.ts && npx vitest run && npm exec -- vitest run',
    typecheck: 'npm run alpha && npm run beta',
    alpha: 'node scripts/alpha.ts',
    beta: 'npm run gamma && node --experimental-transform-types scripts/beta.ts',
    gamma: 'npx tsc -p tsconfig.json',
  });
  const check = await load();
  // direct.ts / npx / npm exec + alpha.ts + beta.ts + gamma 的 npx = 6
  assert.equal(check.verifyChecksOf(root), 6);
});

test('verify.checks：无可识别门禁的脚本整体算一个叶子（与旧口径可比）', async () => {
  const root = fixtureRoot({
    verify: 'npm run opaque',
    opaque: 'tsc -p tsconfig.scripts.json',
  });
  const check = await load();
  assert.equal(check.verifyChecksOf(root), 1);
});
