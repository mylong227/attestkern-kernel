import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/archCheck.ts', import.meta.url));
const baseline = 'scripts/module-dependencies.baseline.txt';
const doc = 'docs/ARCHITECTURE.md';
const initial = '<!-- arch:report:start -->\n<!-- arch:report:end -->\n';
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const fixture = (sources: Readonly<Record<string, string>>) => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-matrix-'));
  roots.push(root);
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  for (const [file, source] of Object.entries(sources)) write(file, source);
  write(doc, initial);
  write(baseline, '');
  const check = (...args: string[]) => {
    const run = spawnSync(process.execPath, [script, root, ...args], { encoding: 'utf8', timeout: 20_000 });
    assert.ifError(run.error);
    return { status: run.status, text: run.stdout + run.stderr };
  };
  return { root, write, check, read: (file: string) => readFileSync(join(root, file), 'utf8') };
};

test('跨模块类型穿透按真实文件识别，类型重导出、路径别名、行内类型与动态引用都受检', () => {
  const app = fixture({
    'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@policy/*': ['./src/kernel/security/*'] } } }),
    'src/kernel/security/private.ts': 'export type Tag = string; export const value = 1;',
    'src/kernel/context/use.ts': "import type { Tag } from '@policy/private.js';",
    'src/kernel/context/reexport.ts': "export type { Tag } from '../security/private.js';",
    'src/kernel/context/inline.ts': "import { type Tag } from '../security/private.ts';",
    'src/kernel/context/type.ts': "type Tag = import('../security/private.ts').Tag;",
    'src/kernel/context/mixed.ts': "import { type Tag, value } from '../security/private.ts';",
    'src/kernel/context/dynamic.ts': "void import(`../security/private.ts`);",
  });
  app.write('src/kernel/context/absolute.ts', `import type { Tag } from '${join(app.root, 'src/kernel/security/private.ts').replaceAll('\\', '/')}';`);
  const result = app.check('--update');
  assert.equal(result.status, 1, result.text);
  for (const name of ['use', 'reexport', 'inline', 'type', 'absolute', 'mixed']) {
    assert.ok(result.text.includes(`internal type src/kernel/context/${name}.ts -> src/kernel/security/private.ts`), result.text);
  }
  for (const name of ['dynamic', 'mixed']) {
    assert.ok(result.text.includes(`internal runtime src/kernel/context/${name}.ts -> src/kernel/security/private.ts`), result.text);
  }
  assert.equal(app.read(doc), initial);
  assert.equal(app.read(baseline), '');
});

test('文件无环也能形成模块环，区分运行时环和只在计入类型后出现的环', () => {
  const app = fixture({
    'src/kernel/context/a.ts': "import '../security/b.ts';",
    'src/kernel/security/b.ts': 'export {};',
    'src/kernel/security/c.ts': "import type { D } from '../context/d.ts';",
    'src/kernel/context/d.ts': 'export type D = string;',
  });
  const types = app.check('--update');
  assert.equal(types.status, 1);
  assert.match(types.text, /cycle all context-memory -> policy-safety/u);
  assert.doesNotMatch(types.text, /cycle runtime/u);
  app.write('src/kernel/security/c.ts', "import '../context/d.ts';");
  const runtime = app.check('--update');
  assert.equal(runtime.status, 1);
  assert.match(runtime.text, /cycle runtime policy-safety -> context-memory/u);
  assert.doesNotMatch(runtime.text, /个运行时依赖环/u);
});

test('基线只减不增，等量替换不得抵消，修复后更新快照撤销旧许可', () => {
  const from = 'src/kernel/context/use.ts';
  const before = "import type { Tag } from '../security/private.ts';";
  const app = fixture({ [from]: before, 'src/kernel/security/private.ts': 'export type Tag = string;' });
  const debt = `internal type ${from} -> src/kernel/security/private.ts\n`;
  app.write(baseline, debt);
  const first = app.check('--update');
  assert.equal(first.status, 0, first.text);
  assert.match(app.read(doc), /context-memory/u);
  app.write(from, "import '../security/private.ts';");
  assert.equal(app.check('--update').status, 1);
  assert.equal(app.read(baseline), debt);
  app.write(from, 'export {};');
  assert.equal(app.check().status, 1);
  assert.equal(app.check('--update').status, 0);
  assert.equal(app.read(baseline), '');
  app.write(from, before);
  assert.equal(app.check().status, 1);
});

test('核心到工具层和基础层到契约的引用不能靠存量表放行', () => {
  const runner = 'src/kernel/core/runner.ts';
  const leaf = 'src/foundation/pure.ts';
  const app = fixture({
    [runner]: "import '../util/logger.ts'; export type { Log } from '../util/logger.ts';",
    'src/kernel/util/logger.ts': 'export type Log = string;',
    [leaf]: "import type { Port } from '../contracts/port.ts';",
    'src/contracts/port.ts': 'export type Port = string;',
  });
  const previous = [
    `support runtime ${runner} -> src/kernel/util/logger.ts`,
    `support type ${runner} -> src/kernel/util/logger.ts`,
    `contract type ${leaf} -> src/contracts/port.ts`,
  ].join('\n') + '\n';
  app.write(baseline, previous);
  const result = app.check('--update');
  assert.equal(result.status, 1, result.text);
  assert.match(result.text, /core 不得 import 具体实现 runtime/u);
  assert.match(result.text, /core 不得 import 具体实现 type/u);
  assert.match(result.text, /foundation 只能依赖 foundation/u);
  assert.equal(app.read(baseline), previous);
  assert.equal(app.read(doc), initial);
});

test('核心可用纯算法和契约，静态示例文本不计边，具体实现和未解析的实现路径均不能入基线', () => {
  const from = 'src/kernel/core/runner.ts';
  const app = fixture({
    [from]: [
      "import type { Port } from '../../contracts/port.ts';", "import '../../foundation/pure.ts';",
      "// import '../autonomy/step.ts';", "const example = \"import '../autonomy/step.ts'\";",
    ].join('\n'),
    'src/contracts/port.ts': 'export type Port = string;',
    'src/foundation/pure.ts': 'export {};',
    'src/kernel/autonomy/step.ts': 'export type Step = string;',
  });
  const ok = app.check('--update');
  assert.equal(ok.status, 0, ok.text);
  app.write(from, "export type { Step } from '../autonomy/step.ts'; import type { Missing } from '../config/notYet.ts';");
  app.write(baseline, `internal type ${from} -> src/kernel/autonomy/step.ts\n`);
  const blocked = app.check('--update');
  assert.equal(blocked.status, 1);
  assert.match(blocked.text, /core 不得 import 具体实现/u);
  assert.match(blocked.text, /autonomy\/step\.ts/u);
  assert.match(blocked.text, /config\/notYet\.ts/u);
});

test('工作台通过宿主契约取服务，基线也不能放行对安全实现的类型依赖', () => {
  const from = 'src/kernel/workbench/server.ts';
  const to = 'src/kernel/security/private.ts';
  const app = fixture({
    [from]: "import type { Host } from '../../contracts/ports/host.ts';",
    [to]: 'export type Guard = string;',
    'src/contracts/ports/host.ts': 'export type Host = string;',
  });
  const ok = app.check('--update');
  assert.equal(ok.status, 0, ok.text);
  app.write(from, "import type { Guard } from '../security/private.ts';");
  app.write(baseline, `internal type ${from} -> ${to}\n`);
  const blocked = app.check('--update');
  assert.equal(blocked.status, 1);
  assert.match(blocked.text, /工作台只能经宿主端口访问内核/u);
});

test('只能访问已声明依赖的真实公开入口，声明依赖不开放模块内部文件', () => {
  const manifest = 'src/kernel/composition/moduleManifest.ts';
  const from = 'src/kernel/context/use.ts';
  const app = fixture({
    'package.json': JSON.stringify({ name: '@attestkern/kernel', exports: { './tools': './dist/tools.js' } }),
    [manifest]: "moduleOf({ id: 'context-memory', requires: [], optionalRequires: ['tools'] });",
    [from]: "export type { Tool } from '@attestkern/kernel/tools';",
    'src/tools.ts': "export type { Tool } from './kernel/adapters/tool/private.ts';",
    'src/kernel/adapters/tool/private.ts': 'export type Tool = string;',
  });
  const ok = app.check('--update');
  assert.equal(ok.status, 0, ok.text);
  assert.match(app.read(doc), /context-memory \| tools \(0 \/ 1\)/u);
  app.write(manifest, "moduleOf({ id: 'context-memory', requires: [] });");
  const undeclared = app.check('--update');
  assert.equal(undeclared.status, 1);
  assert.match(undeclared.text, /internal type .* -> src\/tools.ts/u);
  app.write(manifest, "moduleOf({ id: 'context-memory', requires: ['tools'] });");
  app.write(from, "export type { Tool } from '../adapters/tool/private.ts';");
  assert.equal(app.check('--update').status, 1);
});

test('仓内入口只允许登记的消费方和本模块具名转发，不能凭目录名或声明穿透实现', () => {
  const entry = 'src/kernel/util/api/logging.ts';
  const from = 'src/kernel/context/use.ts';
  const app = fixture({
    [entry]: "export { log } from '../logger.ts';",
    [from]: "import { log } from '../util/api/logging.ts';",
    'src/kernel/util/logger.ts': 'export const log = 1;',
  });
  const ok = app.check('--update');
  assert.equal(ok.status, 0, ok.text);
  assert.match(app.read(doc), /context-memory \| kernel-util \(1 \/ 0\)/u);
  app.write(entry, "export * from '../logger.ts';");
  assert.match(app.check('--update').text, /入口只允许具名转发/u);
  app.write(entry, "export { log } from '../missing.ts';");
  assert.match(app.check('--update').text, /入口只允许具名转发/u);
  app.write('src/kernel/security/private.ts', 'export const log = 2;');
  app.write(entry, "export { log } from '../../security/private.ts';");
  assert.match(app.check('--update').text, /入口不得转发其他模块/u);
  app.write(entry, "export { log } from '../logger.ts';");
  app.write('src/kernel/util/api/unlisted.ts', "export { log } from '../logger.ts';");
  app.write(from, "import '../util/api/unlisted.ts'; import type { log } from '../util/logger.ts';");
  app.write('src/kernel/security/use.ts', "import type { TrustStore } from '../receipts/api/verification.ts';");
  app.write('src/kernel/receipts/api/verification.ts', "export type { TrustStore } from '../store.ts';");
  app.write('src/kernel/receipts/store.ts', 'export type TrustStore = string;');
  const blocked = app.check('--update');
  assert.equal(blocked.status, 1);
  assert.match(blocked.text, /internal runtime .*unlisted\.ts/u);
  assert.match(blocked.text, /internal type .*logger\.ts/u);
  assert.match(blocked.text, /internal type .*verification\.ts/u);
  assert.equal(app.read(baseline), '');
});

test('可选装配入口必须按需加载，同一文件混用静态引用也会被拒绝', () => {
  const from = 'src/kernel/config/load.ts';
  const spec = '../plugin/install/loaders.ts';
  const app = fixture({
    [from]: `const load = () => import('${spec}');`,
    'src/kernel/plugin/install/loaders.ts': "export { PluginLoader } from '../pluginLoader.ts';",
    'src/kernel/plugin/pluginLoader.ts': 'export class PluginLoader {}',
  });
  const ok = app.check('--update');
  assert.equal(ok.status, 0, ok.text);
  app.write(from, `import '${spec}'; const load = () => import('${spec}');`);
  const blocked = app.check('--update');
  assert.equal(blocked.status, 1);
  assert.match(blocked.text, /装配入口必须按需加载/u);
  assert.equal(app.read(baseline), '');
});

test('verbatimModuleSyntax 保留行内 type 产生的空导入，整条 import type 不参与文件运行时环', () => {
  const app = fixture({
    'tsconfig.json': JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
    'src/kernel/context/a.ts': "import { type B } from './b.ts';",
    'src/kernel/context/b.ts': "import './a.ts'; export type B = string;",
  });
  const result = app.check('--update');
  assert.equal(result.status, 1);
  assert.match(result.text, /1 个运行时依赖环/u);
  app.write('src/kernel/context/a.ts', "import type { B } from './b.ts';");
  const combined = app.check('--update');
  assert.equal(combined.status, 1);
  assert.doesNotMatch(combined.text, /个运行时依赖环/u);
  assert.match(combined.text, /1 个文件依赖环（含类型）/u);
  assert.equal(app.read(doc), initial);
  app.write('src/kernel/context/b.ts', 'export type B = string;');
  assert.equal(app.check('--update').status, 0);
});

test('环境入口和配置 schema 只依赖纯值与契约，运行时与类型反向依赖均拒绝', () => {
  const env = 'src/kernel/config/kernelEnv.ts';
  const schema = 'src/kernel/config/schema/configSlice.ts';
  const app = fixture({
    [env]: "import '../../contracts/environment.ts';",
    [schema]: "import '../../../foundation/shape.ts';",
    'src/contracts/environment.ts': 'export {};',
    'src/foundation/shape.ts': 'export {};',
    'src/kernel/config/reader.ts': "import './kernelEnv.ts'; import './schema/configSlice.ts';",
    'src/kernel/composition/runtime.ts': 'export interface Host {}',
  });
  assert.equal(app.check('--update').status, 0);
  assert.match(app.read(doc), /composition \| config-schema \(1 \/ 0\) · environment \(1 \/ 0\)/u);
  app.write(env, "import '../composition/runtime.ts';");
  app.write(schema, "import type { Host } from '../../composition/runtime.ts';");
  const rejected = app.check('--update');
  assert.equal(rejected.status, 1);
  assert.match(rejected.text, /环境和配置 schema 不得依赖装配或能力实现 runtime/u);
  assert.match(rejected.text, /环境和配置 schema 不得依赖装配或能力实现 type/u);
  assert.match(rejected.text, /cycle runtime environment -> composition/u);
  assert.match(rejected.text, /cycle all config-schema -> composition/u);
  assert.equal(app.read(baseline), '');
});

test('同一模块内的纯类型重导出环和自引用均不能写入快照', () => {
  const app = fixture({
    'src/contracts/a.ts': "export type { B } from './b.ts'; export type A = string;",
    'src/contracts/b.ts': "import type { A } from './a.ts'; export type B = A;",
    'src/contracts/c.ts': "export type { C } from './c.ts';",
  });
  const result = app.check('--update');
  assert.equal(result.status, 1);
  assert.match(result.text, /2 个文件依赖环（含类型）/u);
  assert.doesNotMatch(result.text, /个运行时依赖环/u);
  assert.equal(app.read(doc), initial);
});
