
/**
 * 技能包静态权限扫描（商业化路线图 **H1** 分级的第一条腿）。
 *
 * ## 它扫什么
 *
 * 把包内源码/配置当**词法**输入，按规则表找出"危险能力"的**使用证据**：起进程、写文件、
 * 出网、动态求值、读环境变量、读写包外绝对路径。每条发现带**严重级**与**可读理由**，
 * 并归到**能力名**（`process` / `fs-write` / `network` / `eval` / `env` / `abs-path`），
 * 供"声明 vs 实际"的差异测试比对。
 *
 * ## 诚实边界（写进模块而不是藏在 README）
 *
 * 这是**词法扫描**，不是 AST 分析：字符串拼接、`globalThis['ev'+'al']`、编码后再解等手法可以绕过。
 * 因此它在分级里**只降级、不升级**——扫不到不等于安全（`clean` 只表示"没扫出证据"），
 * 而扫到了就一定是证据。这条不对称是本模块唯一重要的性质。
 *
 * @maturity L1 — 六类能力识别 / 注释与字符串里的"提及"不算证据 / 严重级归并 / 输出确定性
 * @maturityEvidence tests/unit/packStaticScanner.test.ts
 */

/** 能力名（声明与实际比对的最小单位）。 */
export type PackCapability =
  'process' | 'fs-write' | 'network' | 'eval' | 'env' | 'abs-path' | 'native-addon';
