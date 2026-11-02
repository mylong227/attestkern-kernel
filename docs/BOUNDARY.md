# 边界与分工（第一版，2026-11-02）

## 这个项目是什么

从 OmniHarness 切出的**独立内核**：`contracts`（契约）+ `kernel`（执行内核）+ `protocols`（协议）。
OmniHarness 是它的第一个消费者。

## 目录

| 目录 | 行数（约） | 说明 |
| ---- | ---------- | ---- |
| `src/contracts` | 11.3K | ports / schema / errors / sdk —— **零实现**，只放类型与端口 |
| `src/kernel` | 113K | 主循环、上下文、工具、门禁、审计、存储、编排、适配器 |
| `src/protocols` | 15.7K | ACP / MCP / A2A / AG-UI |
| `src/compat/apps` | 10 文件 | **过渡物**：从应用层借来的共享件，目标是清零（见下） |

## `compat/` 的 10 个文件（唯一的技术债）

| 文件 | 为什么在这 | 归宿 |
| ---- | ---------- | ---- |
| `apps/server/core/jsonRpc.ts` | JSON-RPC 编解码被四个协议共用 | 下沉为 `kernel/rpc/` |
| `apps/server/transport/lineTransport.ts` | 行传输 | 下沉为 `kernel/transport/` |
| `apps/server/transport/wsFrameCodec.ts` / `wsConnection.ts` | WebSocket 编解码/连接 | 同上 |
| `apps/server/transport/serverAuthGuard.ts` | 绑定安全守卫（回环/令牌） | 下沉为 `kernel/security/` |
| `apps/server/services/safeFs.ts` | 安全文件读写 | 下沉为 `kernel/util/` |
| `apps/cli/serveInstance.ts` | pid/实例记录 | 下沉为 `kernel/util/` |
| `apps/composition/serviceKeys.ts` | DI 服务键 | 下沉为 `kernel/composition/` |
| `apps/enterprise/oidcClient.ts` | OIDC 发现（被 ACP/企业鉴权共用） | 归 `kernel/security/` 或留给应用 |
| `apps/tui/tuiRenderer.ts` | ⚠️ 终端渲染，**不应**在内核里 | **下一版删除/下沉为可选包** |

**硬判据**：`src/compat` 的文件数只降不升；清零后删掉整个 `compat/`。

## 与 OmniHarness 的关系

```
OmniHarness (应用)  ──依赖──▶  OmniKernel (本项目)
        │                          │
        └── CLI / Web / Desktop    └── contracts + kernel + protocols
```

- 应用可以随便改，内核不感知；
- 内核的公开面只从 `src/index.ts` 出（当前 5 个导出，目标 ≤60）；
- 两边的版本各自独立：内核发 `@omniharness/kernel`，应用钉版本。

## 现在能做什么 / 不能做什么

**能**：`npm run typecheck` 通过；`npm run build` 产出 `dist/`；`import { Agent } from './dist/index.js'` 可用。

**不能（下一版补）**：
1. 没有测试（应用仓库里有 700+ 用例，需要按内核边界筛一遍搬过来）；
2. 没有独立 `npm install`（当前 `node_modules` 是指向应用仓库的 junction，见 `.gitignore` 说明）；
3. `src/index.ts` 只导出 5 个符号，公开面远未梳理；
4. `compat/` 10 个文件仍是应用形状。

## 建议的分工

| 人 | 范围 | 第一批任务（按顺序） |
| -- | ---- | -------------------- |
| **A（内核）** | `contracts` / `kernel` / `protocols` | ① `compat/` 10 文件下沉，删 `compat/`；② 从应用仓库搬 20 个纯内核用例；③ `index.ts` 公开面梳理到 ≤60；④ `npm pack` 冒烟 |
| **B（应用）** | OmniHarness 的 `apps/` + `web/` | ① 应用只经 `kernel/index.ts` 依赖（arch 门禁加规则）；② 审计出证（audit/attestation）做成第一个独立工具；③ Web/CLI 继续 |

**交汇点**：内核每发一个 alpha，应用升一次依赖并跑一次全量回归；任何"应用需要改内核内部"的需求，先在内核开 issue，不直接改。

## 复现切分

切分脚本在应用仓库 `tools/extractKernel.mjs`（一次性）。重切：删掉本目录后重跑即可。
