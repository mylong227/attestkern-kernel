---
name: coding-style
description: 本项目编码宪法——凡是写代码、改代码、重构、review（.ts/.mjs 及文档内代码示例）必须先加载并逐条遵守。核心：标准 OOP 类格式（export class + 显式 public/private）、全仓禁用 function 关键字、声明式校验、无冗余、每项一 commit 且提交前 verify 全绿。即使任务没有明确提到风格也要应用。
---

# 编码宪法（用户裁定，硬约束）

## 格式：标准 OOP（逻辑一律收进类，模块 = 类 + 类型，不写自由函数）

```ts
export class Xxx {                          // 文件名 = 类名的 kebab-case
  private constructor() {}                 // 纯静态类：禁止实例化
  public static build(input: Input): Xxx { ... }    // 对外能力：public 显式写出
  private static normalize(v: unknown): V { ... }   // 内部步骤：private 显式写出
  public async open(): Promise<void> { ... }        // 有状态类：实例方法 + 实例字段
}
```

1. **禁 `function` 关键字**（含 export/async/嵌套）：领域逻辑 → 类方法；确无领域归属的一次性闭包 → const 箭头。
2. **成员修饰符全显式**：public/private/protected/static/readonly 一律写出，public 不许省略。
3. 导出符号改名必须同步全链：子路径导出、planCheck 判据字符串、tests、scripts、docs，一处不落。

## 设计

4. **声明式优先**：校验/结构/区间 = 数据 + 组合子（`Shape.objectOf` schema、`runtimeLimitsSchema.ts`）；禁止手写 typeof 链、嵌套 `.every` + 重复 cast。
5. **第二份手写 = 收敛信号**：同类逻辑出现两处即抽共享类（先例：`EnvelopeSignature`、`Shape`）。
6. **fail-closed 分层**：形状守卫（结构）→ 语义复核（跨字段/验签）；问题码机读，不抛裸异常。
7. **无硬编码/无冗余/解耦**：类型住 contracts、实现住 kernel；默认值走 defaults/*.json；跨层走端口接口（ISP）；不留别名 shim。

## 纪律

8. 每项工作一个 conventional commit；提交前 `npm run verify` 全绿并看完整尾部输出；`plan:check` 双向对账，翻状态同 commit 带证据。
9. Win32/Git Bash：写文件用 Write 工具；复杂替换写脚本文件再 node 执行（禁 node -e 内联转义）；管道输出防 CRLF 污染。

## 提交前自检

无 function？成员修饰符显式？同类逻辑有没有第二份？硬编码/shim/循环依赖？verify 全绿？
