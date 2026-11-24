# 决策记录：内部配置类型是否二次合并为嵌套（2026-11-24）

## 背景

`omniharness.json` 已在 alpha.41 合并为 19 个语义段（`ConfigFileCodec` 负责编解码，旧扁平键兼容）。
但内部程序化契约 `OmniHarnessConfig` / `ResolvedConfig` 仍是扁平字段（约 103 个设置 + 37 个端口）。
剩余工作第 1 项问的是：**要不要把内部 TS 类型也改成嵌套**。

## 选项

| 选项 | 做法 | 代价 |
| ---- | ---- | ---- |
| A | `OmniHarnessConfig` 改成 19 个嵌套段，`ConfigFactory.build({ model: {...}, tools: {...} })` | **破坏性公开 API**：所有 `ConfigFactory.build({...})` 调用点、`ResolvedConfig` 消费点、应用嵌入点全部要改；alpha 内没有第二个大版本窗口 |
| B | 保持扁平输入类型；语义分组由既有 `ConfigSections` 只读分区视图提供（model / workspace / tools / security / memory / platform） | 零破坏；`drift:check` 的 `config.fields` 仍是叶子字段数，**嵌套不会降低该指标** |
| C | 新增一套嵌套输入 + `buildSections` 适配器，扁平类型保留 | 两套输入面并存，违反「第二份手写 = 收敛信号」，并抬高公开面 |

## 决策

**选 B：不做破坏性合并。** 理由：

1. **指标不降**：`config.fields` 按叶子字段计数，嵌套只改形状不改数量；为 0 收益做破坏性变更不成立。
2. **语义读面已存在**：`ConfigSections.of(config, 'model'|'tools'|...)` 提供 7 个只读分区，
   新代码已按分区读；`config.bareReads` 机检为 0（没有裸读绕过分区）。
3. **用户面已经嵌套**：真正需要可读性的是 `omniharness.json`，它在 alpha.41 已完成；
   内部 TS 契约服务的是组合根与嵌入方，扁平字段 + 分区视图更利于逐字段默认值与透传检查。
4. **破坏窗口**：真要合并应作为 `1.0`/显式 breaking 版本单独设计，不能混进 alpha 补丁。

## 后续触发条件

若出现下列任一情况，重新评估选项 A：

- 公开面进入 `1.0` 且允许 breaking；
- `config.fields` 需要从 140 降到 60，且产品同意删除/合并具体设置（当前是产品取舍，不是类型形状问题）；
- 出现第三个消费方需要「按段覆盖 + 深合并」的输入语义（届时用选项 C，并同时删掉扁平输入）。

## 影响

- 本决策不修改任何代码与预算；`OmniHarnessConfig` / `ResolvedConfig` 保持现状。
- 剩余清单中的第 1 项按「已决策：不做」收口，不再作为架构欠账。
