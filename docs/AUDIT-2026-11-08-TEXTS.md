# 硬编码文本复审与全量配置化（2026-11-09 收尾）

> 触发：应用侧收编后再次全仓复查「不在配置内的文本硬编码」，并要求**全目录**、
> **含诊断/抛错**一并外置。
> 口径：TS AST 扫描 `src/**/*.ts` 的字符串/模板字面量（注释不计）；「写死」= 含中文的
> 非机器契约文本。每条「已外置」都能指到 `defaults/kernel-texts.json` 的键与反硬编码判据。

## 1. 总量

| 时点 | 中文字面量 | 说明 |
| ---- | ---------- | ---- |
| 复审前 | **3,274 处 / 366 文件**（1,046 throw + 2,228 非诊断） | 含同工作区并行改动的 RFC3161 新代码 |
| 全量外置后 | **0 处 / 0 文件** | 含配置加载器自举报错与浏览器 bundle 投影标签（见 §3） |
| 外置键 | **2,260 条**（`defaults/kernel-texts.json`）+ 21 条 `bootstrap-texts.json` | 键口径 `模块.上下文.类别.序号`；模板变量 `{argN}` |

提示词注入面此前已全部走 `harness-texts.json`；本轮把工具结果、协议报错、校验诊断、
沙箱/媒体/浏览器适配器失败说明、worker 消息、`throw` 文案一并外置。

## 2. 机制

- `KernelTexts.get(key, { argN })`：读 `defaults/kernel-texts.json`，缺键/空串 fail-closed；
  渲染复用 `TextCatalog.replace`（不新增第二份模板实现）。
- 协议层取用统一走 `kernel/protocolsSupport.ts`（单一支撑面），不直插 `kernel/util`。
- 键由 AST codemod 生成：`模块名.方法/字段名.语义类别.序号`；模板表达式按出现顺序转
  `{arg0}`…，调用点以 `String(expr)` 传值，求值顺序不变。
- **反硬编码门禁**：`tests/unit/kernelTexts.test.ts` 调 `scripts/lib/textLiteralScan.mjs`
  扫全仓（1,122 个 `src/**/*.ts`），要求 **0 条残留**；新增文案只能进 `defaults/`，否则测试直接变红。
- 配置加载器自举报错：`defaults/bootstrap-texts.json` + `BootstrapTexts`（按 `import.meta.url`
  直接定位包根，不依赖 `BuiltinDefaults`，避免「读不到配置 → 读配置报错」递归；文件本身坏时只抛
  机器可读错误）。
- 浏览器 bundle 投影标签：`ProjectSessionLabels` 由宿主注入；`workbenchServer` 从 `KernelTexts`
  取，`SessionProjector.project` 缺省中性空串，浏览器 bundle 保持零 `node:` 依赖。

## 3. 例外：已清零

`src/**` 中**没有任何中文字符串/模板字面量**（AST 扫描，注释不计）。`throw new Error(...)`
的文案、`builtinDefaults` / `TextCatalog` / 各文案目录的形状错误、`projectSession` 的 UI 标签
全部有配置来源；唯一留在代码里的自然语言是 `BootstrapTexts` **自身文件损坏时**的
`bootstrap-texts unreadable: <path> (<node error>)` 机器可读错误（英语、无翻译，属于最后兜底，
不再有可配置的语义）。

## 4. 机检证据

- `npm test`：**248 文件 / 1,200 用例全绿**（`kernelTexts.test.ts`：目录完整性 + 全仓 0 残留）。
- `typecheck ×2 / boundary / arch / style / maturity / wiring / build / coverage / doc / stress /
  api / view / plan / cross` 逐项跑绿。
- `view:check`：浏览器 bundle 仍是 2 文件、零 `node:`；`boundary:check`：protocols 单一支撑面。
- 覆盖率地板不变（语句/行约 61%、分支约 73.8%、函数约 73%）。
