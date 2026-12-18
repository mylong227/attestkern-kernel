/**
 * 进程内 AST 解析缓存（门禁脚本共用）。
 *
 * 漂移门禁有多个指标要逐文件扫同一棵 `src` 树（约 2800 个文件）。文本已由
 * `ConvergenceCheck.srcCache` 缓存，这里再缓存 `ts.SourceFile`，避免每个指标重复 parse。
 *
 * 命中条件 = 文本内容相等 + parent 指针模式一致：文本相等即内容相等，所以同一进程内
 * 文件被改写时缓存自动失效，不需要 mtime（也避免 statSync 的额外系统调用）。
 */
import ts from 'typescript-legacy';

/** 一条缓存记录（文本 + 解析模式 + AST）。 */
interface CachedSourceFile {
  readonly text: string;
  readonly parents: boolean;
  readonly source: ts.SourceFile;
}

/** 逐文件解析缓存：同一文件同一文本只 parse 一次。 */
export class SourceFileCache {
  private static readonly entries = new Map<string, CachedSourceFile>();

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 解析（或复用）一个源文件的 AST。
   *
   * @param file 源文件绝对路径（缓存键与诊断文件名）。
   * @param text 源码文本。
   * @param parents 是否建立 parent 指针；只有需要回溯声明作用域的扫描器才开启。
   * @returns TypeScript `SourceFile`。
   */
  public static parse(file: string, text: string, parents: boolean): ts.SourceFile {
    const cached = SourceFileCache.entries.get(file);
    if (cached !== undefined && cached.parents === parents && cached.text === text) {
      return cached.source;
    }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, parents, ts.ScriptKind.TS);
    SourceFileCache.entries.set(file, { text, parents, source });
    return source;
  }
}
