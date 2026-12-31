import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { ConformanceBuild } from '../../scripts/conformanceBuild.ts';

test('R44 编译前后输入漂移、旧产物和同长度替换均不能生成有效协议证据', async () => {
  const root = await mkdtemp(join(tmpdir(), 'build-evidence-'));
  try {
    for (const dir of ['src', 'scripts', 'dist', 'defaults']) await mkdir(join(root, dir));
    const write = (file: string, data: string) => writeFile(join(root, file), data);
    for (const file of ['tsconfig.json', 'package.json', 'src/index.ts', 'scripts/build.ts', 'dist/index.js', 'dist/eval.js',
      'scripts/conformanceRun.ts', 'scripts/conformanceHost.ts', 'scripts/conformanceEvidence.ts']) {
      await write(file, 'aa');
    }
    const proof = new ConformanceBuild(root);
    const before = proof.inputs();
    assert.throws(() => proof.verify(), /构建记录/u);
    await write('src/index.ts', 'ab');
    assert.throws(() => proof.record(before), /构建期间/u);
    proof.record(proof.inputs());
    assert.equal(proof.verify().node, process.version);
    await write('scripts/conformanceHost.ts', 'bb');
    assert.throws(() => proof.verify(), /构建记录/u);
    await write('scripts/conformanceHost.ts', 'aa');
    await write('dist/eval.js', 'bb');
    assert.throws(() => proof.verify(), /构建记录/u);
    await write('dist/eval.js', 'aa');
    await write('src/index.ts', 'aa');
    assert.throws(() => proof.verify(), /构建记录/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
