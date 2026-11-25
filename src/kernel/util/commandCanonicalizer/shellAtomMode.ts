
/**
 * 无损词法片段的引用模式。
 *
 * 2026-11-08 审计 P0（审批缓存键碰撞）：`tokenizeShell` 丢掉引号定界符，导致
 * `echo 'a && rm -rf ~'` 与 `echo a && rm -rf ~` 归一到同一个 canonical 键。
 * 审批缓存键必须**区分**这两者，故这里按「原子 + 引用模式」保留原文结构。
 */
export type ShellAtomMode = 'literal' | 'single' | 'double' | 'escape' | 'operator';
