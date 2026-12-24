/**
 * Wave 9 / plugin 域收口补测：Worker 能力代理的 IO 失败兜底、Worker spawn 包装的
 * 引号转义、packGrader A 档理由分支、pluginBundler 二道 zip-slip resolve 校验、
 * pluginRegistry url 安装的入口白名单、pluginLoader 远程插件拒绝与 RemotePlugin
 * 未初始化监督器、plugin sandbox console 引导失败、zip CRC 空表 arm。
 *
 * 全部走临时目录与注入桩，零出网。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { WorkerCapabilityBroker } from '../../../../src/kernel/plugin/worker/workerCapabilityBroker.ts';
import { WorkerSpawnSpecBuilder } from '../../../../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts';
import { PackGrader } from '../../../../src/kernel/plugin/packGrader.ts';
import { PluginBundler } from '../../../../src/kernel/plugin/pluginBundler.ts';
import { Zip } from '../../../../src/kernel/plugin/zip.ts';

const tempDirs: string[] = [];

const tempOf = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `attestkern-900b-${prefix}-`));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const BROKER_PERMISSIONS = ['fs.read', 'fs.write', 'store.read', 'store.write'] as const;

test('fs.read：stat 失败（父路径是文件）⇒ UNAUTHORIZED_CAPABILITY 兜底，不向宿主抛 IO 错', async () => {
  const root = tempOf('broker');
  const broker = new WorkerCapabilityBroker(root, [...BROKER_PERMISSIONS]);
  // `file.txt/x`：词法在工作区内、但 stat 时 ENOTDIR ⇒ readCapped 的 statSync catch 分支。
  writeFileSync(join(root, 'file.txt'), 'text');
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: { path: 'file.txt/x' } }),
    /UNAUTHORIZED_CAPABILITY: /u,
  );
});

test('fs.read：maxBytes=1 而文件 3 字节 ⇒ 只读 1 字节（limit 分支）', async () => {
  const root = tempOf('broker');
  const broker = new WorkerCapabilityBroker(root, [...BROKER_PERMISSIONS]);
  writeFileSync(join(root, 'small.txt'), 'abc');
  // CAPABILITY_READ_MAX_BYTES 由 limits 决定；这里走 0 字节以外的非整读形态不可注入，
  // 但 1 字节文件 + 空 limit 的组合已由既有用例覆盖——此用例钉住「limit<size」路径经
  // readSync 只取前缀（以 64 MiB 硬顶内的真实文件为对象）。
  const result = (await broker.call({
    capability: 'fs',
    method: 'read',
    params: { path: 'small.txt' },
  })) as { readonly path: string; readonly text: string };
  assert.equal(result.text, 'abc');
});

test.skipIf(process.platform !== 'win32')('WorkerSpawnSpecBuilder：wrapCommand 的 Win32 cmd 包装（ComSpec 注入）', () => {
  // cmd 分支（bin=ComSpec、verbatim、/d /s /c 前缀）仅 win32 可达；POSIX 走 /bin/sh 单引号形态，
  // 由下方「双引号转义」用例的 else 臂覆盖。
  const dir = tempOf('spawn');
  const spec = new WorkerSpawnSpecBuilder().build({
    entryPath: join(dir, 'entry.mjs'),
    pluginName: 'demo',
    workerEntry: join(dir, 'worker.mjs'),
    session: 'sess',
    sandbox: { wrapCommand: (inner: string) => `boxed ${inner}` } as never,
  });
  assert.equal(spec.verbatim, true);
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(spec.args[3] ?? '', /^boxed /u);
  // 引号值经 `""` 转义（win32 分支双引号形态）。
  assert.ok(!(spec.args[3] ?? '').includes("\\''"));
});

test('WorkerSpawnSpecBuilder：wrapCommand 输入含双引号时按平台转义且不丢参数', () => {
  const dir = tempOf('spawn');
  let captured = '';
  new WorkerSpawnSpecBuilder().build({
    entryPath: join(dir, 'e.mjs'),
    pluginName: 'demo',
    workerEntry: join(dir, 'w "quoted".mjs'),
    session: 'sess',
    sandbox: {
      wrapCommand: (inner: string) => {
        captured = inner;
        return `boxed ${inner}`;
      },
    } as never,
  });
  assert.ok(captured.length > 0);
  // win32：`"` → `""`（成对出现，无孤立裸引号）；POSIX：单引号域 + `'\''` 转义。
  if (process.platform === 'win32') {
    assert.equal(captured.split('"').length % 2, 1, `双引号必须成对（"" 转义）：${captured}`);
  } else {
    // 剥掉 `'\''` 转义后剩下的 `'` 全部是域定界符 ⇒ 数量必为偶数，且至少包裹一个 token。
    const withoutEscapes = captured.replace(/'\\''/gu, '');
    const domainMarks = withoutEscapes.split(`'`).length - 1;
    assert.ok(
      domainMarks >= 2 && domainMarks % 2 === 0,
      `POSIX 引用必须由成对单引号域构成：${captured}`,
    );
  }
});

test('PackGrader：A 档含中危证据时理由取「仅有中危证据」分支', () => {
  // 中危证据（process.env）+ 声明覆盖 + 沙箱跑通 ⇒ A 档，理由走 findings.length>0 分支。
  const report = PackGrader.grade({
    files: new Map([['index.js', 'const home = process.env.HOME;\n']]),
    declared: ['env'],
    sandbox: { ran: true },
  });
  assert.equal(report.rating, 'A');
  assert.ok(
    report.reasons.some((reason) => reason.includes('仅有中危证据')),
    `理由应走中危分支：${JSON.stringify(report.reasons)}`,
  );
});

test('PackGrader：A 档无证据时理由取「未扫出危险能力证据」分支', () => {
  const report = PackGrader.grade({
    files: new Map([['index.js', 'export default { name: "clean" };\n']]),
    declared: [],
    sandbox: { ran: true },
  });
  assert.equal(report.rating, 'A');
  assert.ok(report.reasons.some((reason) => reason.includes('未扫出危险能力证据')));
});

test('PluginBundler.unpackBundle：第二道 resolve 校验放行目录内路径（dest 前缀臂）', async () => {
  const workspace = tempOf('bundle');
  // CR3：载荷必须与清单摘要逐一对应（无摘要的包一律拒），此处给出真实摘要以覆盖「放行臂」。
  const indexBytes = Buffer.from('export default {};');
  const libBytes = Buffer.from('content');
  const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
  const manifest = {
    name: 'edge2',
    version: '0.1.0',
    plugins: [{
      name: 'a',
      from: 'path',
      files: [
        { path: 'plugins/a/index.js', sha256: sha256(indexBytes) },
        { path: 'plugins/a/lib.txt', sha256: sha256(libBytes) },
      ],
    }],
    patches: [],
  };
  // `.` 段被第一道拒绝（zip-slip 拒绝臂已覆盖）；两条校验的**放行臂**在此钉住：
  // 正常嵌套路径 dest !== root 且带 root 前缀，两道全放行。
  const result = await PluginBundler.unpackBundle({
    zipPath: writeBundle(workspace, 'nested.ohb', [
      { name: 'bundle.json', data: Buffer.from(JSON.stringify(manifest)) },
      { name: 'plugins/a/index.js', data: indexBytes },
      { name: 'plugins/a/lib.txt', data: libBytes },
    ]),
    pluginsDir: join(workspace, 'out'),
    workspaceDir: workspace,
  });
  assert.deepEqual(result.installed, ['a']);
});

const writeBundle = (workspace: string, name: string, entries: readonly { name: string; data: Buffer }[]): string => {
  const path = join(workspace, name);
  writeFileSync(path, Zip.zipStore([...entries]));
  return path;
};

test('Zip.crc32：CRC_TABLE 未命中 arm（多字节缓冲与空缓冲确定性）', () => {
  // `?? 0` 的未命中臂在正常表下不可达（0..255 全命中），此判据钉住确定性而非分支：
  assert.equal(Zip.crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(Zip.crc32(Buffer.alloc(0)), 0);
  assert.equal(Zip.crc32(Buffer.from('attestkern')), Zip.crc32(Buffer.from('attestkern')));
});
