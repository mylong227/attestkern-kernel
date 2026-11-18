# 2026-11 预研 R：R19 升级方案（遗留总清偿轮：会话上下文贯穿 / 台账总收口 / EOL 卫生）

> 依据用户指令「剩余遗留项全部盘点并全部处理」+ 全量遗留盘点（RESIDUAL 台账 + R15–R18
> 各轮 review 登记不修 + 三项再列后 + 外部阻塞复测）。

## 0. 全量遗留盘点（一页总账）

| # | 遗留项 | 来源 | 处置 |
| ---- | ---- | ---- | ---- |
| 1 | 预检窗口 write-behind 滞后（会话级只读端口缺失） | review-r18 P1-1 | **M112 做**：ToolContext 实时闭包贯穿 |
| 2 | 派生会话 resume 继承源不查（ToolContext 无 provenance） | review-r18 P2-1 | **M112 做**：同一缝贯通（与 #1 一体） |
| 3 | CRLF 混合卫生债（src 133 / scripts 3 / tests 13，共 149 文件；无 .gitattributes） | review-r17 P3-7（三处登记） | **M114 做**：.gitattributes 钉未来 + 有界归一（docs 不动——锚敏感历史区） |
| 4 | OTEL GenAI 投影 | R15/R16/R18 三次再列后 | **维持登记**（2026-11 仍 Development/RC 过渡；触发 = semconv 到 RC；绑定未稳定规范 = 漂移债） |
| 5 | INFUSE IPI 基准参考 | R17 再列后 | **维持登记**（基准非机制；eval 面已自成体系） |
| 6 | MCP draft 增量 | R15 永久清账 | **维持清账**（2026-07-28 全覆盖；draft 仅 OAuth 元数据小改） |
| 7 | npm publish（R3）/ 真实模型回填（R1）/ 外部采用（R4） | RESIDUAL §1 | **用户侧外部阻塞**（本轮复测：npm whoami 401 / DEEPSEEK_API_KEY UNSET 维持）；内核侧一键命令全就绪 |
| 8 | 宿主职责 H1–H8 / 明确不做 N1–N13 | RESIDUAL §2/§3 | **设计内不处理**（有触发条件；RESIDUAL M113 刷新复核） |
| 9 | 各轮「登记不修」散项（R13 M96 布尔旗标 / R14 确认门顺序 doctrine / R15 探针杂项等） | 各轮 §6 | **逐项复核**（M113）：有 doctrine/测试背书的维持；无背书的复活处理 |

## 1. 机制设计（M112 会话上下文贯穿）

- **契约**：`ToolContext` 增可选 `capflowSessionContext`（执行器注入的**实时**闭包——
  返回本会话最近工具输出（recorder 同源，零滞后）与继承指令信道（派生会话））。
- **执行器**：`run()` 入口在 `StepCancellation.withSignal` 富化点链式注入——闭包每次调用
  现读 recorder（与执行器级 CFI **同源同时点**）+ `capflowInheritedTask`（M106 既有
  deps，派生会话经装配链已在位）。
- **消费**：`RunWorkflowTool.resumeCfiCheckOf` 优先用实时闭包（滞后归零 + 链式洗白源
  查询闭合），storage 快照降级为直连 API 无执行器上下文时的回退（该路径滞后边界
  维持登记——宿主职责口径）。
- **闭合声明**：review-r18 P1-1（模型面路径滞后归零）+ P2-1（派生会话继承源闭合）。

## 2. 台账总收口（M113）

- RESIDUAL.md 从「R8 收尾」时代全面刷新到 alpha.32 现状：§0 结论 / §1 外部阻塞复测 /
  §3 不做项触发条件复核 / §4 过期表述增补（本轮 + R15–R18 各轮清偿记录）。
- 各轮「登记不修」逐项复核落账（有 doctrine/测试背书维持；无背书复活）。

## 3. EOL 卫生收口（M114）

- `.gitattributes`：`*.ts / *.mjs / *.json` 钉 `text eol=lf`（未来提交不再引入 CRLF）。
- 归一现存 149 文件（src 133 / scripts 3 / tests 13；行数不变——m4 口径零变化）；
  docs 不动（锚敏感历史区，CRLF 自动探测脚本已兼容）。
