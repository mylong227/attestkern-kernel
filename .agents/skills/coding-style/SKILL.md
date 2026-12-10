---
name: coding-style
description: 通用编程标准 + 本仓附加铁律——凡是写代码、改代码、重构、review（.ts/.mjs 及文档内代码示例）必须先加载并逐条遵守。通用层：类与函数职责单一明确（类一句话、函数名即契约）、显式 public/private、组合优于继承、构造注入、禁 any/var、迪米特法则、命名规范。本仓附加：全仓禁 function 关键字、声明式校验、fail-closed 分层、每项一 commit 且 verify 全绿。即使任务没有明确提到风格也要应用。
---

# 通用编程标准（任何项目适用）

> 设计取向是当代主流的混合范式：用 OOP 组织结构、用纯函数与不可变数据处理逻辑；**组合优于继承**是默认写法。
> **同步约定**：通用层（§0–§3）与用户级技能 `~/.agents/skills/universal-coding-standard/SKILL.md` 同源，
> 改通用规则先改用户级源头再同步到这里；本仓附加铁律（§11–§17）只在本文件维护。

## 0. 类模板（标准形态）

```ts
/** 有状态类：依赖注入 + 实例方法，一句话说清单一职责。 */
export class Ledger {                              // 文件名 = 类名首字母小写的 camelCase，禁止连字符
  private readonly sink: Sink;                     // 状态私有，readonly 能加尽加

  /** @param sink 构造注入——禁止在方法体内 new 具体实现。 */
  public constructor(sink: Sink) {
    this.sink = sink;
  }

  /** 名字即契约：只做名字承诺的事，无隐藏副作用。 */
  public append(entry: Entry): void {
    this.sink.write(entry);
  }
}

/** 纯静态类：无实例状态时才用，私有构造禁止实例化。 */
export class Envelope {
  private constructor() {}

  public static seal(input: Input): Envelope { /* ... */ }

  private static normalize(value: unknown): Normalized { /* ... */ }
}
```

## 1. 第一规则：职责单一且明确

1. 类职责必须能用一句话说清且不含「和/或」，类名要体现这句话；说不清就拆。
2. 函数名即契约：只做名字承诺的事，禁止隐藏副作用与「顺便」干活；方法体保持单一抽象层次、一屏以内。

## 2. 形态硬规则

3. 成员修饰符全显式：public/private/protected/static/readonly 一律写出，public 不许省略。
4. 禁 `any`（用 unknown 加收窄）；禁 `var`，优先 `const`。
5. 一个文件一个主类，文件名与类名对应；公开类、公开方法与关键字段必须有 JSDoc（`@param`/`@returns`）。
6. 依赖一律构造注入；跨模块协作面向接口；复用行为用组合，不用继承。
7. 不可变优先：`readonly` 能加尽加，值对象做成不可变。
8. 方法参数不超过 3 个；禁布尔旗标参数（拆方法或收成选项对象）；命令与查询分离。
9. 控制流优先早返回、查表与多态，避免深层 if/else 嵌套；不写 `a.getB().getC()` 链式取值（迪米特法则）。
10. 命名：类用名词、方法用动词、布尔返回用 is/has/can；禁用 Manager/Helper/Utils 兜底；同类逻辑出现第二份即抽共享类。

## 3. 重构信号（出现即处理）

上帝类 / Feature Envy（方法大量访问别的对象的字段）/ switch 爆炸 / Utils 堆积 / 改一处要动五个文件。

---

# 本仓附加铁律（omniharness-kernel）

11. **禁 `function` 关键字**（含 export/async/嵌套）：领域逻辑 → 类方法；确无领域归属的一次性闭包 → const 箭头。
12. **声明式优先**：校验/结构/区间 = 数据 + 组合子（`Shape.objectOf` schema、`runtimeLimitsSchema.ts`）；禁止手写 typeof 链、嵌套 `.every` + 重复 cast。
13. **fail-closed 分层**：形状守卫（结构）→ 语义复核（跨字段/验签）；问题码机读，不抛裸异常。
14. **无硬编码/无冗余/解耦**：类型住 contracts、实现住 kernel；默认值走 defaults/*.json；跨层走端口接口（ISP）；不留别名 shim。
15. 导出符号改名必须同步全链：子路径导出、`drift:check` 预算、tests、scripts、docs，一处不落。
16. 每项工作一个 conventional commit；提交前 `npm run verify` 全绿并看完整尾部输出；`drift:check` 预算**只降不升**——确需上调，必须在提交说明写清「为什么旧值不可达」。
17. Win32/Git Bash：写文件用 Write 工具；复杂替换写脚本文件再 node 执行（禁 node -e 内联转义）；管道输出防 CRLF 污染。
18. **禁止用叙事代替机检**：不得再把「里程碑/判据/提额理由」写进门禁标题；要防的每一种漂移，必须是 `drift:check` 里一个可实测指标。

# 提交前自检

类职责能一句话说清？函数名即契约、无夹带？修饰符全显式（public 不省略）？无 function（本仓）？禁 any/var？构造注入？同逻辑出现第二份？硬编码/shim/循环依赖？verify 全绿？
