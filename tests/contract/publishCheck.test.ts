/**
 * `PublishCheck` 的判据（2026-11-15，R3 辅助）：把 `npm publish` 的 401/404 拆成可执行的前置条件。
 *
 * 用注入的 fetch / auth 证明四类事实：token 有效且版本未发布 ⇒ 绿；registry 回 401 ⇒ 红且
 * 如实报 HTTP 状态；publishConfig 未钉 public/alpha ⇒ 红；同名版本已存在 ⇒ 红。测试不触网。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from '../unit/gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface FetchResponse {
  status: number;
  json: () => Promise<unknown>;
}

interface PublishCheckLike {
  evaluate(
    root: string,
    options?: {
      auth?: { registry: string; token: string | null };
      fetchImpl?: (url: string, init?: { headers?: Record<string, string> }) => Promise<FetchResponse>;
      git?: (args: readonly string[]) => string;
      drift?: () => { ok: boolean; output: string };
    },
  ): Promise<{
    ok: boolean;
    problems: string[];
    facts: {
      name: string;
      version: string;
      declaredTag: string;
      whoami: string | null;
      published: string | null;
      distTags: Record<string, string | { tag?: string; version?: string }> | null;
      headSubject: string | null;
      driftOk: boolean | null;
      lockVersion: string | null;
    };
  }>;
}

const loadCheck = async (): Promise<PublishCheckLike> => {
  const module = await GateScriptLoader.load<{ PublishCheck: PublishCheckLike }>(
    REPO,
    'scripts/publishCheck.ts',
  );
  return module.PublishCheck;
};

/** 夹具：一个 publishConfig 齐全的项目根。 */
const fixture = (pkg: Record<string, unknown>): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-publish-check-'));
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  mkdirSync(join(root, 'native'), { recursive: true });
  writeFileSync(join(root, 'native', 'attestkern_napi.node'), '');
  return root;
};

const AUTH = { registry: 'https://registry.test', token: 'npm_test_token' };

/** 最小 fetch 桩：whoami 与 package 文档各一条响应。 */
const fakeFetch =
  (whoami: FetchResponse, pkg: FetchResponse) =>
  async (url: string): Promise<FetchResponse> =>
    url.endsWith('/-/whoami') ? whoami : pkg;

const GOOD_PKG = {
  name: '@attestkern/kernel',
  version: '0.1.0-alpha.19',
  files: ['dist', 'native'],
  publishConfig: { access: 'public', tag: 'alpha' },
  scripts: { prepack: 'npm run build && node scripts/exportsClosure.ts' },
};

/** git 桩：HEAD / tag / HEAD 主题各一（tag 为 null 时模拟 tag 不存在）。 */
const gitAt =
  (head: string, tag: string | null, subject = 'chore(release): 0.1.0-alpha.19') =>
  (args: readonly string[]): string => {
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return `${head}\n`;
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      if (tag === null) throw new Error('fatal: Needed a single revision');
      return `${tag}\n`;
    }
    if (args[0] === 'log' && args[1] === '-1') return `${subject}\n`;
    throw new Error(`unexpected git args: ${args.join(' ')}`);
  };

test('PublishCheck：HEAD 必须与 v<version> tag 一致（否则发布产物与 tag / 宿主 vendor 对不上）', async () => {
  const check = await loadCheck();
  const auth = AUTH;
  const fetchOk = fakeFetch(
    { status: 200, json: async () => ({ username: 'mylong227' }) },
    { status: 404, json: async () => ({}) },
  );
  const sha = 'a'.repeat(40);

  const matched = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(matched, { auth, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
  } finally {
    rmSync(matched, { recursive: true, force: true });
  }

  const drifted = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(drifted, {
      auth,
      fetchImpl: fetchOk,
      git: gitAt(sha, 'b'.repeat(40)),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('不一致')));
  } finally {
    rmSync(drifted, { recursive: true, force: true });
  }

  const untagged = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(untagged, { auth, fetchImpl: fetchOk, git: gitAt(sha, null) });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('不存在')));
  } finally {
    rmSync(untagged, { recursive: true, force: true });
  }
});

test('PublishCheck：CHANGELOG 必须有本版本段（发布记录守卫）', async () => {  const check = await loadCheck();
  const sha = 'a'.repeat(40);
  const fetchOk = fakeFetch(
    { status: 200, json: async () => ({ username: 'mylong227' }) },
    { status: 404, json: async () => ({}) },
  );

  const withSection = fixture(GOOD_PKG);
  try {
    writeFileSync(join(withSection, 'CHANGELOG.md'), '## 0.1.0-alpha.19 — 2026-11-15\n\n- 变更\n', 'utf8');
    const result = await check.evaluate(withSection, {
      auth: AUTH,
      fetchImpl: fetchOk,
      git: gitAt(sha, sha),
    });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
  } finally {
    rmSync(withSection, { recursive: true, force: true });
  }

  const stale = fixture(GOOD_PKG);
  try {
    writeFileSync(join(stale, 'CHANGELOG.md'), '## 0.1.0-alpha.18 — 2026-11-14\n', 'utf8');
    const result = await check.evaluate(stale, {
      auth: AUTH,
      fetchImpl: fetchOk,
      git: gitAt(sha, sha),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('CHANGELOG')));
  } finally {
    rmSync(stale, { recursive: true, force: true });
  }
});

test('PublishCheck：token 有效 + 未发布 ⇒ 绿；401 / 配置缺失 / 版本已存在 ⇒ 红', async () => {
  const check = await loadCheck();

  const fresh = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(fresh, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 200, json: async () => ({ username: 'mylong227' }) },
        { status: 404, json: async () => ({}) },
      ),
    });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.equal(result.facts.whoami, 'mylong227');
    assert.equal(result.facts.published, null);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }

  const unauthorized = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(unauthorized, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 401, json: async () => ({}) },
        { status: 404, json: async () => ({}) },
      ),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('HTTP 401')));
  } finally {
    rmSync(unauthorized, { recursive: true, force: true });
  }

  const configless = fixture({
    name: '@attestkern/kernel',
    version: '0.1.0-alpha.19',
    scripts: { prepack: 'npm run build' },
  });
  try {
    const result = await check.evaluate(configless, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 200, json: async () => ({ username: 'mylong227' }) },
        { status: 404, json: async () => ({}) },
      ),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('publishConfig.access')));
    assert.ok(result.problems.some((problem) => problem.includes('publishConfig.tag')));
  } finally {
    rmSync(configless, { recursive: true, force: true });
  }

  const alreadyPublished = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(alreadyPublished, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 200, json: async () => ({ username: 'mylong227' }) },
        { status: 200, json: async () => ({ versions: { '0.1.0-alpha.19': {} } }) },
      ),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('已存在')));
  } finally {
    rmSync(alreadyPublished, { recursive: true, force: true });
  }

  const noNative = fixture(GOOD_PKG);
  try {
    rmSync(join(noNative, 'native'), { recursive: true, force: true });
    const result = await check.evaluate(noNative, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 200, json: async () => ({ username: 'mylong227' }) },
        { status: 404, json: async () => ({}) },
      ),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('native')));
  } finally {
    rmSync(noNative, { recursive: true, force: true });
  }
});

test('PublishCheck：HEAD 必须是 chore(release) 提交（R4 判据一：alpha.48 红灯 tag 教训）', async () => {
  const check = await loadCheck();
  const sha = 'a'.repeat(40);
  const fetchOk = fakeFetch(
    { status: 200, json: async () => ({ username: 'mylong227' }) },
    { status: 404, json: async () => ({}) },
  );

  const releaseHead = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(releaseHead, { auth: AUTH, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.equal(result.facts.headSubject, 'chore(release): 0.1.0-alpha.19');
  } finally {
    rmSync(releaseHead, { recursive: true, force: true });
  }

  const fixHead = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(fixHead, {
      auth: AUTH,
      fetchImpl: fetchOk,
      git: gitAt(sha, sha, 'fix(config): 路由条目凭据'),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('chore(release)')));
  } finally {
    rmSync(fixHead, { recursive: true, force: true });
  }
});

test('PublishCheck：drift 棘轮必须绿（R4 判据二：带病发布兜底）', async () => {  const check = await loadCheck();
  const sha = 'a'.repeat(40);
  const fetchOk = fakeFetch(
    { status: 200, json: async () => ({ username: 'mylong227' }) },
    { status: 404, json: async () => ({}) },
  );
  const git = gitAt(sha, sha);

  /** drift 判据只在仓内结账场景执行——夹具放一个 convergenceCheck.ts 占位触发该路径。 */
  const withDriftScript = (): string => {
    const root = fixture(GOOD_PKG);
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'convergenceCheck.ts'), '// fixture placeholder\n', 'utf8');
    return root;
  };

  const greenRoot = withDriftScript();
  try {
    const result = await check.evaluate(greenRoot, {
      auth: AUTH,
      fetchImpl: fetchOk,
      git,
      drift: () => ({ ok: true, output: '[drift:check] OK —— 14 项指标全部在预算内' }),
    });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.equal(result.facts.driftOk, true);
  } finally {
    rmSync(greenRoot, { recursive: true, force: true });
  }

  const redRoot = withDriftScript();
  try {
    const result = await check.evaluate(redRoot, {
      auth: AUTH,
      fetchImpl: fetchOk,
      git,
      drift: () => ({
        ok: false,
        output: '[drift:check] 失败 —— 3 项超预算：\n  - 「src.lines」实测 174757 > 预算 174599',
      }),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('drift:check 红') && problem.includes('超预算')));
  } finally {
    rmSync(redRoot, { recursive: true, force: true });
  }

  // 非仓内结账（无 scripts）时跳过且 driftOk=null——不误伤打包/安装场景。
  const packaged = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(packaged, { auth: AUTH, fetchImpl: fetchOk, git });
    assert.equal(result.facts.driftOk, null);
  } finally {
    rmSync(packaged, { recursive: true, force: true });
  }
});

test('PublishCheck：dist-tag 一致性（S2：alpha tag 必须钉在当前 major.minor 线）', async () => {
  const check = await loadCheck();
  const sha = 'a'.repeat(40);
  const fetchOk = fakeFetch(
    { status: 200, json: async () => ({ username: 'mylong227' }) },
    { status: 404, json: async () => ({}) },
  );

  // registry 文档带 dist-tags：声明 tag 指向当前版本线 ⇒ 绿。
  const aligned = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(aligned, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 200, json: async () => ({ username: 'mylong227' }) },
        {
          status: 200,
          json: async () => ({ versions: {}, 'dist-tags': { alpha: '0.1.0-alpha.18' } }),
        },
      ),
    });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.deepEqual(result.facts.distTags, { alpha: '0.1.0-alpha.18' });
  } finally {
    rmSync(aligned, { recursive: true, force: true });
  }

  // tag 被挪到别的 major.minor 线 ⇒ 红（安装方按 tag 装到旧线）。
  const driftedTag = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(driftedTag, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 200, json: async () => ({ username: 'mylong227' }) },
        {
          status: 200,
          json: async () => ({ versions: {}, 'dist-tags': { alpha: '3.2.1' } }),
        },
      ),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('dist-tags.alpha') && problem.includes('不在同一条')));
  } finally {
    rmSync(driftedTag, { recursive: true, force: true });
  }

  // tag 缺失 ⇒ 红。
  const missingTag = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(missingTag, {
      auth: AUTH,
      fetchImpl: fakeFetch(
        { status: 200, json: async () => ({ username: 'mylong227' }) },
        { status: 200, json: async () => ({ versions: {}, 'dist-tags': { latest: '0.1.0-alpha.18' } }) },
      ),
    });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('dist-tags 缺少')));
  } finally {
    rmSync(missingTag, { recursive: true, force: true });
  }

  // registry 404（首发布）/ offline ⇒ 跳过不红。
  const firstPublish = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(firstPublish, { auth: AUTH, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.equal(result.facts.distTags, null);
  } finally {
    rmSync(firstPublish, { recursive: true, force: true });
  }
});

test('PublishCheck：rust/Cargo.toml 版本必须与 package.json 一致（原生二进制自述版本）', async () => {
  const check = await loadCheck();
  const sha = 'a'.repeat(40);
  const fetchOk = fakeFetch(
    { status: 200, json: async () => ({ username: 'mylong227' }) },
    { status: 404, json: async () => ({}) },
  );
  const withCargo = (version: string): string => {
    const root = fixture(GOOD_PKG);
    mkdirSync(join(root, 'rust'), { recursive: true });
    writeFileSync(
      join(root, 'rust', 'Cargo.toml'),
      `[workspace]\nmembers = []\n\n[workspace.package]\nversion = "${version}"\n`,
    );
    return root;
  };

  const matched = withCargo(String(GOOD_PKG.version));
  try {
    const result = await check.evaluate(matched, { auth: AUTH, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
  } finally {
    rmSync(matched, { recursive: true, force: true });
  }

  const drifted = withCargo('0.1.0-alpha.47');
  try {
    const result = await check.evaluate(drifted, { auth: AUTH, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('rust/Cargo.toml 版本')));
  } finally {
    rmSync(drifted, { recursive: true, force: true });
  }
});

test('PublishCheck：package-lock.json 根版本必须与 package.json 一致（版本单一主源）', async () => {
  const check = await loadCheck();
  const sha = 'a'.repeat(40);
  const fetchOk = fakeFetch(
    { status: 200, json: async () => ({ username: 'mylong227' }) },
    { status: 404, json: async () => ({}) },
  );
  const withLock = (version: string): string => {
    const root = fixture(GOOD_PKG);
    writeFileSync(
      join(root, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3, packages: { '': { version } } }),
      'utf8',
    );
    return root;
  };

  const matched = withLock(String(GOOD_PKG.version));
  try {
    const result = await check.evaluate(matched, { auth: AUTH, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.equal(result.facts.lockVersion, GOOD_PKG.version);
  } finally {
    rmSync(matched, { recursive: true, force: true });
  }

  const drifted = withLock('0.1.0-alpha.18');
  try {
    const result = await check.evaluate(drifted, { auth: AUTH, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('package-lock.json 版本')));
  } finally {
    rmSync(drifted, { recursive: true, force: true });
  }

  // 无 lockfile（打包/夹具场景）：不报问题、lockVersion=null。
  const noLock = fixture(GOOD_PKG);
  try {
    const result = await check.evaluate(noLock, { auth: AUTH, fetchImpl: fetchOk, git: gitAt(sha, sha) });
    assert.equal(result.facts.lockVersion, null);
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
  } finally {
    rmSync(noLock, { recursive: true, force: true });
  }
});
