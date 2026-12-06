import { readdirSync } from 'node:fs';
import type { PathSuggestionPort } from '../../../../contracts/ports/tool/pathSuggestionPort.ts';

/**
 * ENOENT 时的近似路径建议器（R32，PLAN-2026-11-M 快准收敛轮）。
 *
 * 动机：`read_file`/`list_dir`/`edit` 打不存在的路径是**最高频的重试驱动**——模型拿到
 * 「文件不存在」后只能盲猜下一个名字再试（实测往返 2-4 步）。本类在失败文案里直接给出
 * 工作区近似候选（≤3 条），把「盲试 N 次」压成「一次命中或一次改道」。
 *
 * 成本护栏：只在**失败路径**触发；有界走目录（深度 ≤3、条目 ≤2000、单目录 ≤100 项）；
 * 按 root 缓存 30s（失败通常扎堆在同一批路径上，二次失败零 IO）。确定性：候选按
 * (得分降序, 名典序) 排序，同输入同输出。
 */
export class PathSuggestion implements PathSuggestionPort {
  /** 端口实例入口（委托静态实现；R32 组合根以实例注入）。 */
  public annotate(error: string, workspaceRoot: string, missingPath: string, kind: 'file' | 'dir'): string {
    return PathSuggestion.annotateStatic(error, workspaceRoot, missingPath, kind);
  }

  /** 单例缓存键：workspaceRoot → { 路径清单, 过期时刻 }。 */
  private static readonly cache = new Map<string, { readonly files: readonly string[]; readonly expiresAt: number }>();

  /** 缓存有效期（毫秒）。 */
  private static readonly CACHE_TTL_MS = 30_000;
  /** 目录遍历最大深度（相对 root）。 */
  private static readonly MAX_DEPTH = 3;
  /** 遍历条目总数上限。 */
  private static readonly MAX_ENTRIES = 2_000;
  /** 单目录条目上限（node_modules 类巨型目录直接放弃该层）。 */
  private static readonly MAX_PER_DIR = 100;
  /** 建议条数上限。 */
  private static readonly MAX_SUGGESTIONS = 3;
  /** 跳过的目录名（依赖/产物目录，全是噪声）。 */
  private static readonly SKIP_DIRS: ReadonlySet<string> = new Set([
    'node_modules', '.git', 'dist', 'build', 'out', 'target', '.omniharness', 'coverage',
  ]);

  /**
   * 给 ENOENT 失败文案追加近似候选（无候选/非失败场景原样返回）。
   * @param error 原始失败文案。
   * @param workspaceRoot 工作区根。
   * @param missingPath 模型给的相对路径。
   * @param kind 目标类型（file=找文件，dir=找目录）。
   * @returns 追加候选后的文案（无候选时原样）。
   */
  public static annotateStatic(
    error: string,
    workspaceRoot: string,
    missingPath: string,
    kind: 'file' | 'dir',
  ): string {
    const candidates = PathSuggestion.suggest(workspaceRoot, missingPath, kind);
    if (candidates.length === 0) return error;
    return `${error}工作区内近似路径候选：${candidates.join('、')}（按名称相似度排序，最多 3 条）。`;
  }

  /**
   * 计算近似候选（确定性：得分降序 → 名典序）。
   * @param workspaceRoot 工作区根。
   * @param missingPath 缺失路径。
   * @param kind 目标类型。
   * @returns 候选相对路径（≤3 条）。
   */
  public static suggest(workspaceRoot: string, missingPath: string, kind: 'file' | 'dir'): readonly string[] {
    const normalized = missingPath.replace(/\\/gu, '/').replace(/^\.?\/+/u, '').trim();
    if (normalized === '') return [];
    const files = PathSuggestion.inventoryOf(workspaceRoot);
    if (files.length === 0) return [];
    // split 结果至少一个元素；?? 只为类型收口。
    /* v8 ignore next 1 */
    const wantedName = normalized.split('/').pop() ?? normalized;
    const wantedDir = normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : '';
    const scored: { readonly path: string; readonly score: number }[] = [];
    for (const path of files) {
      const isDir = path.endsWith('/');
      const bare = isDir ? path.slice(0, -1) : path;
      if (kind === 'file' && isDir) continue;
      if (kind === 'dir' && !isDir) continue;
      // split 结果至少一个元素；?? 只为类型收口。
      /* v8 ignore next 1 */
      const name = bare.split('/').pop() ?? bare;
      let score = 0;
      // 完整路径前缀命中 > 目录同位 > 文件名相同 > 文件名相似度。
      if (bare === normalized) score = 100;
      else if (wantedDir !== '' && (bare.startsWith(`${wantedDir}/`) || bare === wantedDir)) score = 70;
      // 文件名完全相同必须排在最前：similarity 的上限也是 100，给 50 会输给相似项。
      else if (name.toLowerCase() === wantedName.toLowerCase()) score = 100;
      else score = PathSuggestion.similarity(name.toLowerCase(), wantedName.toLowerCase());
      if (score >= 40) scored.push({ path: bare, score });
    }
    scored.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
    return scored.slice(0, PathSuggestion.MAX_SUGGESTIONS).map((item) => item.path);
  }

  /**
   * 有界遍历工作区取相对路径清单（目录带尾斜杠；缓存 30s）。
   * @param root 工作区根。
   * @returns 相对路径数组（失败/超限截断为已收集部分）。
   */
  private static inventoryOf(root: string): readonly string[] {
    const cached = PathSuggestion.cache.get(root);
    const now = Date.now();
    if (cached !== undefined && cached.expiresAt > now) return cached.files;
    const files: string[] = [];
    PathSuggestion.walk(root, '', 0, files);
    const snapshot = [...files];
    // 缓存有界：最多留 8 个根（评测/多会话场景），插序淘汰。
    while (PathSuggestion.cache.size >= 8) {
      const oldest = PathSuggestion.cache.keys().next().value;
      // 循环条件保证 size ≥ 8 > 0，keys().next() 必非空；守卫只为类型收口。
      /* v8 ignore next 1 */
      if (oldest === undefined) break;
      PathSuggestion.cache.delete(oldest);
    }
    PathSuggestion.cache.set(root, { files: snapshot, expiresAt: now + PathSuggestion.CACHE_TTL_MS });
    return snapshot;
  }

  /**
   * 递归收集（深度 ≤3、总量 ≤2000、单目录 ≤100；跳过噪声目录）。
   * @param absoluteRoot 绝对根。
   * @param prefix 当前相对前缀。
   * @param depth 当前深度。
   * @param out 收集器。
   */
  private static walk(absoluteRoot: string, prefix: string, depth: number, out: string[]): void {
    if (depth > PathSuggestion.MAX_DEPTH || out.length >= PathSuggestion.MAX_ENTRIES) return;
    let entries: readonly string[] = [];
    let dirs: readonly string[] = [];
    try {
      const raw = readdirSync(absoluteRoot === '' ? '.' : absoluteRoot, { withFileTypes: true });
      if (raw.length > PathSuggestion.MAX_PER_DIR) return;
      // 只把**文件**放进裸名清单：目录另有带 / 的形态，双写会让目录名成为文件候选。
      entries = raw.filter((entry) => !entry.isDirectory()).map((entry) => entry.name);
      dirs = raw.filter((entry) => entry.isDirectory() && !PathSuggestion.SKIP_DIRS.has(entry.name)).map((entry) => entry.name);
    } catch {
      return;
    }
    for (const name of entries) {
      if (out.length >= PathSuggestion.MAX_ENTRIES) return;
      out.push(`${prefix}${name}`);
    }
    for (const name of dirs) {
      if (out.length >= PathSuggestion.MAX_ENTRIES) return;
      out.push(`${prefix}${name}/`);
      PathSuggestion.walk(`${absoluteRoot}/${name}`, `${prefix}${name}/`, depth + 1, out);
    }
  }

  /**
   * 编辑距离相似度（0..100；小写已由调用方归一）。
   * @param a 候选名。
   * @param b 期望名。
   * @returns 相似度分。
   */
  private static similarity(a: string, b: string): number {
    // 滚动一行 DP（空间 O(min)），上限长度防大名卡顿。
    const maxLen = 64;
    const s = a.slice(0, maxLen);
    const t = b.slice(0, maxLen);
    let prev = new Array<number>(t.length + 1);
    let curr = new Array<number>(t.length + 1);
    for (let j = 0; j <= t.length; j += 1) prev[j] = j;
    for (let i = 1; i <= s.length; i += 1) {
      curr[0] = i;
      for (let j = 1; j <= t.length; j += 1) {
        // 滚动数组按 t.length+1 预填，下标恒在界内；?? 只为类型收口。
        /* v8 ignore next 4 */
        curr[j] = Math.min(
          (prev[j] ?? 0) + 1,
          (curr[j - 1] ?? 0) + 1,
          (prev[j - 1] ?? 0) + (s[i - 1] === t[j - 1] ? 0 : 1),
        );
      }
      const swap = prev;
      prev = curr;
      curr = swap;
    }
    // DP 末格必已填充；?? 只为类型收口。
    /* v8 ignore next 1 */
    const distance = prev[t.length] ?? Math.max(s.length, t.length);
    return Math.max(0, Math.round((1 - distance / Math.max(s.length, t.length)) * 100));
  }
}
