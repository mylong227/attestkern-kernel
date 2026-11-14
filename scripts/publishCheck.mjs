#!/usr/bin/env node
/**
 * 发布前自检（R3 辅助，2026-11-15）。
 *
 * 为什么需要：`npm publish` 失败时 registry 只给 401/404，**到底缺什么**要人去猜——
 * token 失效？scope 不存在？publishConfig 没钉 tag？本脚本把发布前置条件变成一条
 * 可执行命令，并在不满足时给出可行动的结论（fail-closed，绝不假装「就绪」）。
 *
 * 检查项：
 *  1. npm token：读 `~/.npmrc` 的 `_authToken`（支持 `${ENV}`），直连 registry
 *     `/-/whoami` 验真——401 即红并如实报 HTTP 状态（不再经 npm.cmd，避免 shell 吞 stderr）；
 *  2. `publishConfig.access=public` + `publishConfig.tag=alpha`（不许误发 latest）；
 *  3.`prepack` 存在（发布包必须带构建与 exports 闭包检查）；
 *  4. 同名版本是否已存在（已存在则明确报「覆盖发布」而不是让 npm 回 403）。
 *
 * 用法：`npm run publish:check`（人读）/ `npm run publish:check -- --json`（机读）。
 * 退出码：0 通过 / 2 凭据或配置未就绪 / 1 其它失败。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 默认 registry（npmrc 未声明时）。 */
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

/** 最小可注入的 fetch 形状（测试用）。 */
/** @typedef {(url: string, init?: {headers?: Record<string, string>}) => Promise<{status: number, json: () => Promise<unknown>}>} FetchLike */

export class PublishCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('PublishCheck 是纯静态类，禁止实例化');
  }

  /**
   * 评估发布前置条件。
   * @param {string} root 项目根（含 package.json）。
   * @param {object} [options] 注入项（测试用）。
   * @param {{registry: string, token: string | null}} [options.auth] 覆盖凭据读取。
   * @param {FetchLike} [options.fetchImpl] 覆盖 fetch。
   * @returns {Promise<{ok: boolean, problems: string[], facts: {name: string, version: string, whoami: string | null, published: string | null}}>} 结论。
   */
  static async evaluate(root, options = {}) {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const problems = [];
    const publishConfig = pkg.publishConfig ?? {};
    if (publishConfig.access !== 'public') {
      problems.push('package.json 的 publishConfig.access 必须是 public');
    }
    if (publishConfig.tag !== 'alpha') {
      problems.push('package.json 的 publishConfig.tag 必须是 alpha（防止误发 latest）');
    }
    if (typeof pkg.scripts?.prepack !== 'string' || pkg.scripts.prepack.trim() === '') {
      problems.push('package.json 缺少 prepack（发布包必须先构建并跑 exports 闭包）');
    }

    const auth = options.auth ?? PublishCheck.readAuth();
    const fetchImpl = options.fetchImpl ?? fetch;
    let whoami = null;
    if (auth.token === null || auth.token === '') {
      problems.push('未找到 npm token：~/.npmrc 无 _authToken（先 npm login 或写入 token）');
    } else {
      try {
        const response = await fetchImpl(`${auth.registry}/-/whoami`, {
          headers: { authorization: `Bearer ${auth.token}` },
        });
        if (response.status === 200) {
          const body = await response.json();
          whoami = typeof body?.username === 'string' ? body.username : null;
          if (whoami === null) problems.push('registry 认了 token 但未返回用户名');
        } else {
          problems.push(`npm token 被 registry 拒绝（HTTP ${String(response.status)}）：token 失效/撤销或权限不足`);
        }
      } catch (error) {
        problems.push(`registry 不可达：${PublishCheck.messageOf(error)}`);
      }
    }

    let published = null;
    try {
      const encoded = encodeURIComponent(String(pkg.name)).replace('%40', '@');
      const response = await fetchImpl(`${auth.registry}/${encoded}`);
      if (response.status === 200) {
        const body = await response.json();
        const versions = body?.versions ?? {};
        if (Object.prototype.hasOwnProperty.call(versions, String(pkg.version))) {
          published = String(pkg.version);
        }
      }
    } catch {
      // 离线只影响「是否已发布」的提示，不改变凭据结论。
    }
    if (published !== null) {
      problems.push(`registry 已存在 ${String(pkg.name)}@${String(pkg.version)}：再发布会冲突`);
    }

    return {
      ok: problems.length === 0,
      problems,
      facts: {
        name: String(pkg.name),
        version: String(pkg.version),
        whoami,
        published,
      },
    };
  }

  /**
   * 从 npmrc 读取 registry 与 token（`_authToken` 支持 `${ENV}` 间接）。
   * @param {NodeJS.ProcessEnv} [env] 环境（测试注入）。
   * @returns {{registry: string, token: string | null}} 凭据。
   */
  static readAuth(env = process.env) {
    const path = env['NPM_CONFIG_USERCONFIG'] ?? join(homedir(), '.npmrc');
    let text = '';
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return { registry: DEFAULT_REGISTRY, token: null };
    }
    const registry = /^registry\s*=\s*(\S+)/mu.exec(text)?.[1] ?? DEFAULT_REGISTRY;
    const raw = /_authToken\s*=\s*(\S+)/u.exec(text)?.[1] ?? null;
    let token = raw;
    if (token !== null && token.startsWith('${') && token.endsWith('}')) {
      token = env[token.slice(2, -1)] ?? null;
    }
    return { registry: registry.replace(/\/+$/u, ''), token };
  }

  /**
   * 从异常里提一行可行动原因。
   * @param {unknown} error 异常。
   * @returns {string} 原因。
   */
  static messageOf(error) {
    if (typeof error === 'object' && error !== null) {
      const message = String(error.message ?? '');
      if (message !== '') return message.split('\n')[0].trim();
    }
    return String(error);
  }

  /**
   * CLI 入口。
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径）。
   * @returns {Promise<number>} 退出码（0 通过 / 2 未就绪 / 1 其它）。
   */
  static async main(argv) {
    const json = argv.includes('--json');
    let result;
    try {
      result = await PublishCheck.evaluate(process.cwd());
    } catch (error) {
      console.error(`[publish:check] 失败 —— ${PublishCheck.messageOf(error)}`);
      return 1;
    }
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`package：${result.facts.name}@${result.facts.version}`);
      console.log(`npm 身份：${result.facts.whoami ?? '（未认证）'}`);
      console.log(`registry 上该版本：${result.facts.published ?? '不存在（首发布）'}`);
      if (result.problems.length > 0) {
        console.error('[publish:check] 未就绪：');
        for (const problem of result.problems) console.error(`  - ${problem}`);
        console.error('  解除后执行：npm run verify && npm publish --tag alpha');
      } else {
        console.log('[publish:check] OK —— 凭据与配置就绪（先 npm run verify，再 npm publish --tag alpha）');
      }
    }
    return result.ok ? 0 : 2;
  }

  /**
   * 判断本模块是否被直接执行。
   * @returns {boolean} 直接执行返回 true。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (PublishCheck.isMain()) {
  process.exitCode = await PublishCheck.main(process.argv.slice(2));
}
