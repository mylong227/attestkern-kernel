# 硬编码文本复审与全量配置化（2026-11-09 收尾）

> 触发：应用侧收编后再次全仓复查「不在配置内的文本硬编码」，并要求**全目录**、
> **含诊断/抛错**一并外置。
> 口径：TS AST 扫描 `src/**/*.ts` 的字符串/模板字面量（注释不计）；「写死」= 含中文的
> 非机器契约文本。每条「已外置」都能指到 `defaults/kernel-texts.json` 的键与反硬编码判据。

## 1. 总量

| 时点 | 中文字面量 | 说明 |
| ---- | ---------- | ---- |
| 复审前 | **3,274 处 / 366 文件**（1,046 throw + 2,228 非诊断） | 含同工作区并行改动的 RFC3161 新代码 |
| 全量外置后 | **39 处 / 9 文件** | 34 处配置加载器自举报错 + 5 处浏览器 bundle UI 标签（见 §3） |
| 外置键 | **2,255 条**（`defaults/kernel-texts.json`） | 键口径 `模块.上下文.类别.序号`；模板变量 `{argN}` |

提示词注入面此前已全部走 `harness-texts.json`；本轮把工具结果、协议报错、校验诊断、
沙箱/媒体/浏览器适配器失败说明、worker 消息等一并外置。

## 2. 机制

- `KernelTexts.get(key, { argN })`：读 `defaults/kernel-texts.json`，缺键/空串 fail-closed；
  渲染复用 `TextCatalog.replace`（不新增第二份模板实现）。
- 键由 AST codemod 生成：`模块名.方法/字段名.语义类别.序号`；模板表达式按出现顺序转
  `{arg0}`…，调用点以 `String(expr)` 传值，求值顺序不变。
- **反硬编码门禁**：`tests/unit/kernelTexts.test.ts` 调 `scripts/lib/textLiteralScan.mjs`
  扫全仓 1,097 个文件，要求 0 条残留；新增文案只能进 `defaults/`，否则测试直接变红。
- 协议层取用统一走 `kernel/protocolsSupport.ts`（单一支撑面），不直插 `kernel/util`。

## 3. 保留在代码里的 39 处（两处技术例外，门禁显式放行）

| 位置 | 数量 | 为什么不能外置 |
| ---- | ---- | -------------- |
| `builtinDefaults` / `TextCatalog` / `KernelTexts` / `harnessTexts` / `toolTexts` / `reportTexts` / `toolResultTexts` / `toolExposureLexicon` | 34 | **配置加载器自举报错**：配置文件缺失/损坏时，报错必须仍能说人话；若报错也去读配置，会递归失败并静默成空错误 |
| `kernel/workbench/projectSession.ts` | 5 | **浏览器 bundle**：`workbench-view` 运行时图要求零 `node:` 依赖，不能 `import` 走 `node:fs` 的目录。这 5 条 UI 标签应由宿主注入（下一批 API 变更） |

除上述位置外，`src/**` 已无中文文案残留；`throw new Error(...)` 的文案也已外置。

## 4. 机检证据

- `npm test`：**248 文件 / 1,199 用例全绿**（新增 `kernelTexts.test.ts`：目录完整性 + 全仓残留扫描）。
- `typecheck ×2 / boundary / arch / style / maturity / wiring / build / coverage / doc / stress /
  api / view / plan / cross` 逐项跑绿。
- `view:check`：浏览器 bundle 仍是 2 文件、零 `node:`；`boundary:check`：protocols 单一支撑面。
- 覆盖率地板不变（语句/行约 61%、分支约 73.7%、函数约 72.9%）。
