# AGENTS.md —— 编码宪法（对所有在此仓库工作的 AI/代理生效）

> `.agents/skills/coding-style/SKILL.md` 的镜像，供读取 AGENTS.md 约定的工具（DeepSeek 等）加载；修改时两处同步。

## 格式：标准 OOP（逻辑一律收进类，模块 = 类 + 类型，不写自由函数）

```ts
export class Xxx {                          // 文件名 = 类名首字母小写的 camelCase，禁止连字符
  private constructor() {}                 // 纯静态类：禁止实例化
  public static build(input: Input): Xxx { ... }    // 对外能力：public 显式写出
  private static normalize(v: unknown): V { ... }   // 内部步骤：private 显式写出
  public async open(): Promise<void> { ... }        // 有状态类：实例方法 + 实例字段
}
```

1. **禁 `function` 关键字**（含 export/async/嵌套）：领域逻辑 → 类方法；确无领域归属的一次性闭包 → const 箭头。
2. **成员修饰符全显式**：public/private/protected/static/readonly 一律写出，public 不许省略。
3. 导出符号改名必须同步全链：子路径导出、`drift:check` 预算、tests、scripts、docs，一处不落。

## 设计

4. **声明式优先**：校验/结构/区间 = 数据 + 组合子（`Shape.objectOf` schema、`runtimeLimitsSchema.ts`）；禁止手写 typeof 链、嵌套 `.every` + 重复 cast。
5. **第二份手写 = 收敛信号**：同类逻辑出现两处即抽共享类（先例：`EnvelopeSignature`、`Shape`）。
6. **fail-closed 分层**：形状守卫（结构）→ 语义复核（跨字段/验签）；问题码机读，不抛裸异常。
7. **无硬编码/无冗余/解耦**：类型住 contracts、实现住 kernel；默认值走 defaults/*.json；跨层走端口接口（ISP）；不留别名 shim。

## 纪律

8. 每项工作一个 conventional commit；提交前 `npm run verify` 全绿并看完整尾部输出；`drift:check` 预算**只降不升**——确需上调，必须在提交说明写清「为什么旧值不可达」。
9. Win32/Git Bash：写文件用 Write 工具；复杂替换写脚本文件再 node 执行（禁 node -e 内联转义）；管道输出防 CRLF 污染。
10. **禁止用叙事代替机检**：不得再把「里程碑/判据/提额理由」写进门禁标题；要防的每一种漂移，必须是 `drift:check` 里一个可实测指标。

## 提交前自检

无 function？成员修饰符显式？同类逻辑有没有第二份？硬编码/shim/循环依赖？新增开关/子路径/可选依赖是否抬高了 drift 预算？verify 全绿？
