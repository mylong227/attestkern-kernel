/**
 * 覆盖率缺口收口（2026-12-12 CR5）：
 * 三处「配置 + env → 生效值」解析器的**非默认分支**（配置已给 / env 已给 / 非法值 / 区间收敛）。
 * 这些分支只在真实宿主配过对应项时才走，长期是分支覆盖率的缺口；本文件用注入式 env 覆盖，
 * 不触碰 `process.env`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RuntimeFlags } from '../../src/kernel/core/runtimeFlags.ts';
import { runtimePolicyResolver } from '../../src/kernel/config/runtimePolicyResolver.ts';
import { MediaConfigResolver } from '../../src/kernel/config/mediaConfigResolver.ts';
import { SsrfPolicy } from '../../src/kernel/security/ssrfPolicy.ts';
import { RuleApproval } from '../../src/kernel/adapters/approval/ruleApproval.ts';
import { commandGlob } from '../../src/kernel/adapters/approval/commandGlob.ts';
import { WorkspaceGuard } from '../../src/kernel/util/workspaceGuard.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('MediaConfigResolver：全字段配置 + env 覆盖 + 区间收敛', () => {
  const resolved = MediaConfigResolver.resolve(
    {
      ffmpegPath: ' C:/bin/ffmpeg.exe ',
      ffprobePath: '   ',
      maxFrames: 1000,
      maxDimension: 1,
      maxFrameBytes: 1,
      maxTotalBytes: 1,
      maxInputBytes: 1_000_000_000,
      timeoutMs: 1,
      sceneThreshold: 9,
      videoFormat: 'png',
      jpegQuality: 1,
      extraSearchPaths: ['/opt/bin', '', 'C:/tools'],
    },
    { ATTESTKERN_MEDIA_MAX_FRAMES: '4', ATTESTKERN_MEDIA_MAX_DIMENSION: '512', ATTESTKERN_MEDIA_TIMEOUT_MS: '5000' },
  );
  assert.equal(resolved.ffmpegPath, ' C:/bin/ffmpeg.exe ', '非空配置原样保留（不 trim 改写宿主路径）');
  assert.equal(resolved.ffprobePath, undefined, '空白串视为未配置');
  assert.equal(resolved.maxFrames, 32, '配置越界收敛到上限');
  assert.equal(resolved.maxDimension, 128, '配置越界收敛到下限');
  assert.equal(resolved.maxFrameBytes, 65_536);
  assert.equal(resolved.maxTotalBytes, 262_144);
  assert.equal(resolved.maxInputBytes, 1_000_000_000);
  assert.equal(resolved.timeoutMs, 1_000);
  assert.equal(resolved.sceneThreshold, 1);
  assert.equal(resolved.videoFormat, 'png');
  assert.equal(resolved.jpegQuality, 2);
  assert.deepEqual(resolved.extraSearchPaths, ['/opt/bin', 'C:/tools']);
});

test('MediaConfigResolver：仅有 env 时 env 生效，其余回落默认值', () => {
  const resolved = MediaConfigResolver.resolve(undefined, {
    ATTESTKERN_MEDIA_MAX_FRAMES: '6',
    ATTESTKERN_MEDIA_MAX_DIMENSION: '2048',
    ATTESTKERN_MEDIA_TIMEOUT_MS: '',
  });
  assert.equal(resolved.maxFrames, 6);
  assert.equal(resolved.maxDimension, 2048);
  assert.equal(resolved.timeoutMs, 120_000, '空 env 回落默认');
  assert.equal(resolved.ffmpegPath, undefined);
  assert.equal(resolved.videoFormat, 'jpeg');
});

test('MediaConfigResolver：非法 env 文本回落默认（不抛）', () => {
  const resolved = MediaConfigResolver.resolve(undefined, { ATTESTKERN_MEDIA_MAX_FRAMES: 'many' });
  assert.equal(resolved.maxFrames, 8);
});

test('SsrfPolicy：显式清单逐条校验并小写归一', () => {
  const policy = SsrfPolicy.resolveSsrfPolicy({
    metadataHosts: ['Example.COM'],
    internalSuffixes: ['.Corp.Internal'],
    ipv4Blocks: [['10.0.0.0', 8]],
  });
  assert.deepEqual(policy.metadataHosts, ['example.com']);
  assert.deepEqual(policy.internalSuffixes, ['.corp.internal']);
  assert.deepEqual(policy.ipv4Blocks, [['10.0.0.0', 8]]);
  // 三条独立解析入口同样接受缺省（回落数据默认表）。
  assert.ok(SsrfPolicy.resolveMetadataHosts(undefined).length > 0);
  assert.ok(SsrfPolicy.resolveInternalSuffixes(undefined).length > 0);
  assert.ok(SsrfPolicy.resolveIpv4Blocks(undefined).length > 0);
});

test('SsrfPolicy：非法条目 fail-closed 且文案点名', () => {
  assert.throws(() => SsrfPolicy.resolveMetadataHosts(['bad host']), /metadataHosts/u);
  assert.throws(() => SsrfPolicy.resolveInternalSuffixes(['corp']), /必须以 "\." 开头/u);
  assert.throws(() => SsrfPolicy.resolveInternalSuffixes([' bad ']), /internalSuffixes/u);
  assert.throws(() => SsrfPolicy.resolveIpv4Blocks([['999.0.0.1', 8]]), /网段地址/u);
  assert.throws(() => SsrfPolicy.resolveIpv4Blocks([['10.0.0.0', 33]]), /前缀长度/u);
  assert.throws(
    () => SsrfPolicy.resolveIpv4Blocks([['10.0.0.0', '8' as unknown as number]]),
    /前缀长度/u,
  );
});

test('RuntimeFlags：provenanceGuard 四档 + 三态回落', () => {
  const flagOf = (raw: string) => runtimePolicyResolver.resolve({ ATTESTKERN_PROVENANCE_GUARD: raw });
  assert.equal(flagOf('1').provenanceGuard, 'enforce');
  assert.equal(flagOf('true').provenanceGuard, 'enforce');
  assert.equal(flagOf('0').provenanceGuard, 'off');
  assert.equal(flagOf('false').provenanceGuard, 'off');
  assert.equal(flagOf('').provenanceGuard, 'off');
  assert.equal(flagOf('shadow').provenanceGuard, 'shadow');
  assert.throws(() => flagOf('audit').provenanceGuard, /未知的生效模式/u);
});

test('RuntimeFlags：数值开关的非法/边界值口径（坏值不变成关闭）', () => {
  const flags = runtimePolicyResolver.resolve({
    ATTESTKERN_LOOP_MAX_MS: '8h',
    ATTESTKERN_LOOP_SOFT_MS: '0',
    ATTESTKERN_TURN_TOKEN_BUDGET: '-5',
    ATTESTKERN_TURN_SOFT_TOKEN_BUDGET: '1.9',
    ATTESTKERN_CONTEXT_WINDOW: '0',
  });
  assert.equal(flags.loopMaxMs, 8 * 60 * 60 * 1000, '非法时长回落缺省而非关闭');
  assert.equal(flags.loopSoftMs, 0, '0 = 显式关闭');
  assert.equal(flags.turnTokenBudget, 0, '<=0 视为未配置');
  assert.equal(flags.softTokenBudget, 1, '软预算按 floor 取整');
  assert.equal(flags.contextWindow, undefined);
  assert.equal(runtimePolicyResolver.resolve({}).loopMaxMs, 8 * 60 * 60 * 1000);
});

test('RuntimeFlags.intEnv：未配置/空白/非整数/小于下限回落，正常值生效', () => {
  assert.equal(RuntimeFlags.intEnv('X', 9, 1, {}), 9);
  assert.equal(RuntimeFlags.intEnv('X', 9, 1, { X: '  ' }), 9);
  assert.equal(RuntimeFlags.intEnv('X', 9, 1, { X: '2.5' }), 9);
  assert.equal(RuntimeFlags.intEnv('X', 9, 1, { X: '0' }), 9);
  assert.equal(RuntimeFlags.intEnv('X', 9, 2, { X: '4' }), 4);
});

test('RuleApproval：默认决策缺省 deny、ask 回调有无、glob 注入与命令规范化', async () => {
  const request = (target: string): { readonly sessionId: string; readonly toolName: string; readonly target: string } => ({
    sessionId: 's',
    toolName: 'shell',
    target,
  });
  const bare = new RuleApproval({ rules: [] });
  assert.equal(await bare.decide(request('ls')), 'deny', '未配置 defaultDecision ⇒ deny');
  assert.equal(await bare.decide({ ...request('ls'), toolName: 'write_file' }), 'deny');

  const askCalled: string[] = [];
  const ask = new RuleApproval({
    rules: [],
    defaultDecision: 'ask',
    askHandler: async (req) => {
      askCalled.push(req.target);
      return 'allow';
    },
  });
  assert.equal(await ask.decide(request('rm -rf /')), 'allow');
  assert.deepEqual(askCalled, ['rm -rf /']);

  const askWithoutHandler = new RuleApproval({ rules: [], defaultDecision: 'ask' });
  assert.equal(await askWithoutHandler.decide(request('ls')), 'deny', 'ask 无回调 ⇒ deny');

  const prefixed = new RuleApproval({
    rules: [
      { toolName: 'shell', commandPrefix: 'rm -rf', decision: 'deny' },
      { commandGlob: 'git *', decision: 'ask' },
    ],
    askHandler: async () => 'allow',
    glob: commandGlob,
  });
  assert.equal(await prefixed.decide(request('RM   -RF /')), 'deny', '大小写/空白归一 + token 边界');
  assert.equal(await prefixed.decide(request('rmdir x')), 'deny', 'token 边界：rm -rf 不匹配 rmdir（回落默认 deny）');
  assert.equal(await prefixed.decide(request('git status')), 'allow');
});

test('WorkspaceGuard：根目录本身/不存在根/大小写归一的前缀判定', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-guard-gap-'));
  try {
    const guard = new WorkspaceGuard(root);
    assert.equal(guard.isInside(join(root, 'a.txt')), true);
    assert.equal(guard.isInside(join(root, '..', 'escape.txt')), false);
    // 根不存在 ⇒ 只做词法判定（不因 realpath 失败误拒）。
    const missing = new WorkspaceGuard(join(root, 'missing-root'));
    assert.equal(missing.isInside(join(root, 'missing-root', 'x.txt')), true);
    // 根目录本身（`/` / `C:\`）不得拼出双分隔符。
    const driveRoot = new WorkspaceGuard(process.platform === 'win32' ? 'C:\\' : '/');
    assert.equal(driveRoot.isInside(process.platform === 'win32' ? 'C:\\Windows' : '/etc'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('WorkspaceGuard：realpath 不可判定错误 ⇒ fail-closed（不得静默退回词法判定）', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-guard-eperm-'));
  try {
    const denied = (): never => {
      const error = new Error('EPERM: operation not permitted') as Error & { code?: string };
      error.code = 'EPERM';
      throw error;
    };
    const guard = new WorkspaceGuard(root, denied);
    assert.throws(() => guard.resolveSafe('a.txt'), /fail-closed|真实路径|真实落点/u);
    assert.equal(guard.isInside('a.txt'), false);
    // 根不存在时仍按词法判定（不因 realpath 失败误拒尚未初始化的根）。
    const missing = new WorkspaceGuard(join(root, 'missing-root'), denied);
    assert.equal(missing.isInside(join(root, 'missing-root', 'x.txt')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
