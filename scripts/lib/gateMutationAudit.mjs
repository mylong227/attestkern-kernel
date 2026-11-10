/**
 * 门禁变异判据的**强度检查**（2026-11-10 机检硬化）。
 *
 * 旧判据只数 `test(` 出现次数：把 5 个变异用例改成空体、辅助字符串留在注释里，仍然会绿。
 * 本类改为按用例分段，要求每个变异用例真的**调用断言或门禁辅助**：
 * `assert.*` / `expectBoundaryRed(` / `computePublicSymbols(`。
 */
export class GateMutationAudit {
  /** 每个变异用例至少要有的一类证据。 */
  static WIRED = /(?:assert\.|expectBoundaryRed\(|computePublicSymbols\()/u;

  constructor() {
    throw new Error('GateMutationAudit 是纯静态类，禁止实例化');
  }

  /**
   * 分析变异测试源码。
   * @param {string} text 源码文本（`tests/unit/gateMutation.test.ts`）。
   * @returns {{ok: boolean, tests: number, wired: number}} 结论。
   */
  static analyze(text) {
    // 以「行首 test( / it(」切段：每段对应用例体（文件结构：辅助函数在前，用例在后）。
    const segments = text.split(/\n(?=(?:test|it)\()/u).filter((part) => /^(?:test|it)\(/u.test(part.trim()));
    let wired = 0;
    for (const segment of segments) {
      if (GateMutationAudit.WIRED.test(segment)) wired += 1;
    }
    return { ok: segments.length >= 5 && wired === segments.length, tests: segments.length, wired };
  }
}
