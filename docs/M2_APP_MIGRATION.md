# M2 前置测绘：OmniHarness 接入内核的迁移面（2026-11-03）

> **性质**：测绘，不是新规划源。里程碑状态仍以 [ROADMAP.md](ROADMAP.md) 为准。
> **为什么先测**：M2 的退出条件是「应用钉版本 + 全量回归绿」。在动手改 104 个文件之前，
> 先把「到底要改什么」变成数字，否则迁移会变成一次无法评估的大爆炸。

## 1. 实测数字（本机，2026-11-03）

| 口径 | 数字 | 复核方式 |
| ---- | ---- | -------- |
| `src/apps` 内指向 `kernel`/`contracts`/`protocols` 的内部导入 | **421 处** | `Select-String -Path (Get-ChildItem src/apps -Recurse -Filter *.ts)` + 正则 |
| 涉及的应用文件 | **104 个** | 同上，按文件去重 |
| 不同的导入目标（spec 去重） | **253 个** | 同上 |
| 按层：kernel / contracts / protocols | 267 / 144 / 10 | 同上 |
| 包名导入（`@omniharness/kernel`） | **0 处** | `Select-String -Pattern "@omniharness/kernel"` |

kernel 侧热点（前 8）：`util` 73、`adapters` 58、`plugin` 32、`config` 28、`core` 12、
`evolution` 11、`autonomy` 11、`security` 10。

## 2. 这三类导入的处置方式不同

| 类别 | 典型目标 | 处置 | 原因 |
| ---- | -------- | ---- | ---- |
| **A. 契约类型** | `contracts/ports/**`（144） | 应全部落在公开面（59 符号）；缺的类型先补进 `contracts/index.ts`（受 ≤60 约束） | 类型是应用与内核之间的唯一契约，必须公开 |
| **B. 通用工具** | `kernel/util/**`（73）、`kernel/plugin`（32） | 要么下沉为契约 + 公开入口，要么应用自带一份（它已不是「内核能力」） | 内核不承诺内部路径；这些工具多半是应用的便利件 |
| **C. 装配面** | `kernel/adapters/**`（58）、`kernel/config/**`（28） | 应用**不该 import**：应改为 `ConfigFactory` 选项注入 / 组合根装配 | 适配器归属由内核决定，应用只该选实现 |

> 结论先说：**421 处里没有一处应该原样保留**。A 类要收进公开面，B 类要重新归属，
> C 类要改成注入——这就是 M2 的主体工作量，也是「内核卖边界、应用卖体验」的落地。

## 3. 建议顺序（每批一个可回归的 commit）

1. **建立基线**：应用当前分支跑一次 `npm run typecheck` + `npm run regress`，记下绿/红与耗时；
   没基线就无法判断迁移是否引入回归。
2. **A 类优先（类型面）**：按 app 子目录分批，把 `contracts/ports/**` 导入换成公开面；
   缺的公开符号先在**内核**开 issue / 加导出（受 `api:check` ≤60 约束），不要应用侧私接。
3. **C 类次之（装配面）**：`adapters` / `config` 导入逐个改成 `ConfigFactory` 选项或组合根注入；
   这一步不改行为，只改「谁 new 谁」。
4. **B 类最后（工具面）**：逐文件决定「上收进内核公开面」还是「应用自带」；
   每决定一个就删一处导入，`tsc` 是唯一裁判。
5. **切换依赖**：以上做完后，`src/{kernel,contracts,protocols}` 才可整体删除，
   `package.json` 钉 `@omniharness/kernel` 版本；全量回归结果记入 ROADMAP §6。

## 4. 现在就能做 / 现在不能做

- **能做**：第 1–4 步都不需要 registry——本地 `file:` 安装即可让 `tsc` 给出真实缺口；
- **不能做**：第 5 步的「钉版本」需要 registry 上有版本（见 ROADMAP §7：凭据未提供）。

> 纪律：在 `src/{kernel,contracts,protocols}` 还存在于应用仓库时，不要把「应用依赖内核」
> 写成已完成——那只是两套内核并存，静态检查照样绿，但实际跑的是旧副本。

## 5. 风险

| 风险 | 对策 |
| ---- | ---- |
| 迁移中两套内核并存，回归绿但跑的是旧副本 | 每批删除对应 `src/` 副本后再跑回归；「删了还绿」才算迁移完成 |
| 公开面被应用需求撑破（>60） | 先问「应用能否自带」；不能才上收，且同批更新 `api:check` 预算与理由 |
| 104 个文件同时改导致 review 失效 | 按 app 子目录分批，每批 ≤15 文件，独立 commit |
| 迁移期间 alpha 升级叠加 | 迁移窗口内冻结内核版本；只接受阻断性修复 |

---

## 6. kernel-compat 退役操作手册（M24 后评估，2026-11-07）

> M22/M23/M24 后，plugin / media / eval 三域已回到内核（含配置装配缝与判据）。应用侧
> `src/host/kernel-compat/`（142 个 .ts 文件，其中 plugin/media 子树为本次退役对象）的退役路径：

| 步骤 | 动作 | 门禁 |
| ---- | ---- | ---- |
| 1 | 内核打 tag（v0.1.0-alpha.11，含 M22–M24）并 `npm pack` 冒烟 | 内核 `npm run verify` 全绿（master 现状：24 里程碑 / 70 判据） |
| 2 | 应用 `scripts/vendorKernel.mjs` 重建 vendored tgz（含 native） | lock integrity 一致 |
| 3 | 改写消费点：47 个应用文件里的 `host/kernel-compat` 导入改指 `@omniharness/kernel` 深路径（plugin/media/eval 部分） | 应用 `kernel:check`：导入 ⊆ 内核承诺清单 |
| 4 | 内核重生成承诺闭包（`scripts/exportsClosure.mjs` 从应用源码生成）随 alpha.11 提交 | `m21-explicit-exports`：无通配 + 全部指向存在 dist |
| 5 | 删除 kernel-compat 内已退役子树（每批 ≤15 文件、独立 commit） | 「删了还绿」：应用 verify 全链（typecheck×3 + kernel:check + web 748 + desktop 30） |

**现状数字（2026-11-07 实测）**：应用 `@omniharness/kernel` 导入 309 处已就绪；kernel-compat
被 47 个应用文件消费；plugin/media/eval 在内核侧已带判据（M22–M24 共 +37 用例）与装配缝
（PluginStackAssembler / MediaStack 随种子 / eval 口径库 + 23 个长任务 fixture）。

**不做的事**：`pluginProfile` 的 profile use 流程留在应用仓（serve 语义，非内核能力）；kv/vault
等仍无内核对应物的 compat 文件本轮不动。
