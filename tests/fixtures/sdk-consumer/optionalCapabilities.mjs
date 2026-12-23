import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { join } from 'node:path';

// 新进程只观察自己实际解析的 ESM。无需替换 SDK 模块，也不会开启外部调试端口。
const session = new Session();
const loaded = new Set();
session.connect();
session.on('Debugger.scriptParsed', ({ params: { url } }) => {
  const prefix = '/dist/kernel/';
  if (url.includes(prefix)) loaded.add(url.split(prefix).at(-1));
});
await session.post('Debugger.enable');

const { ConfigFactory, MemoryStorage, MockModel, SilentEventPort, DenyApproval, PassthroughSandbox } =
  await import('@attestkern/kernel');
const host = () => ({
  workspaceRoot: process.cwd(),
  model: new MockModel(),
  storage: new MemoryStorage(),
  events: new SilentEventPort(),
  approvals: new DenyApproval(),
  sandbox: new PassthroughSandbox(),
});
const gif = 'media/gifDecoder.js';
const video = 'adapters/media/ffmpegFrameExtractor.js';
const lsp = 'adapters/lsp/lspProcessAdapter.js';
const plugins = 'plugin/installedPluginLoader.js';
const heavy = [
  gif, video, lsp, plugins, 'adapters/browser/browserSession.js',
  'adapters/browser/playwrightBrowserSession.js', 'eval/reliabilityReport.js',
  'eval/reliabilityReport/reliabilityReports.js',
];
const defaultConfig = ConfigFactory.build(host());
assert.ok(defaultConfig.tools.list().length > 0);
assert.equal(defaultConfig.lsp, undefined);
assert.equal(defaultConfig.pluginStack, undefined);
const config = ConfigFactory.build({
  ...host(),
  lspServer: { serverCommand: join(process.cwd(), 'missing-language-server'), serverArgs: [] },
  plugin: { enabled: true },
  media: { ffmpegPath: join(process.cwd(), 'missing-ffmpeg') },
});
const extractor = config.mediaStack.extractor;
assert.ok(extractor.supports('gif') && extractor.supports('video'));
assert.equal(config.lsp.ready, false);
await config.lsp.shutdown();
assert.deepEqual(config.pluginStack.names(), []);
const beforeUse = heavy.filter(path => loaded.has(path));
assert.deepEqual(beforeUse, []);

const absolutePath = join(process.cwd(), 'pixel.gif');
await writeFile(absolutePath, Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
const request = {
  absolutePath,
  probe: { kind: 'gif', container: 'gif' },
  selection: { strategy: 'uniform', maxFrames: 1, startMs: 0, maxDimension: 64,
    maxFrameBytes: 4096, maxTotalBytes: 4096, sceneThreshold: 0.5 },
  timeoutMs: 2000,
};
await assert.rejects(extractor.extract({ ...request, signal: AbortSignal.abort() }), { name: 'AbortError' });
assert.equal(loaded.has(gif), false);
const frames = await Promise.all([extractor.extract(request), extractor.extract(request)]);
assert.deepEqual(frames.map(result => result.frames.length), [1, 1]);
assert.deepEqual(heavy.filter(path => loaded.has(path)), [gif]);

await assert.rejects(config.lsp.workspaceSymbols('foo'), /ENOENT|启动|进程/u);
assert.equal(config.lsp.ready, false);
await config.lsp.shutdown();
assert.deepEqual(heavy.filter(path => loaded.has(path)), [gif, lsp]);

const loading = config.pluginStack.loadInstalled();
await config.pluginStack.disposeAll();
assert.deepEqual(await loading, []);
assert.deepEqual(heavy.filter(path => loaded.has(path)), [gif, lsp, plugins]);
const unavailable = await extractor.extract({ ...request, probe: { kind: 'video', container: 'mp4' } });
assert.deepEqual(unavailable.frames, []);
assert.match(unavailable.notes.join(' '), /missing-ffmpeg/u);
const afterUse = heavy.filter(path => loaded.has(path));
session.disconnect();
process.stdout.write(JSON.stringify({ beforeUse, afterUse }));
