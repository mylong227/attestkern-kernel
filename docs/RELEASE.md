# 发布手册（alpha 通道）

> 目的：把「发布一次」从口头流程变成可执行清单。**当前唯一阻塞是 npm 凭据**（见 §0），
> 其余步骤都已验证过。机检入口：`npm run publish:check`。

## 0. 当前状态（2026-11-17 实测，alpha.25）

| 项 | 结果 |
| ---- | ---- |
| 打包（master 基线） | `1f83503`（R12 第一批 M88–M92 + 二轮收口）实测：**3.9 MB / 3,713 文件**（`.tmp/release/omniharness-kernel-0.1.0-alpha.25.tgz`）；app 尚钉 alpha.24——**发版后需重新 vendor alpha.25**（cross:check 已提示） |
| 安装/冒烟 | app 已安装该 vendored tgz，`kernel:check` 通过（284 源文件 / 290 导入 / integrity 一致 / 原生实载）；空目录安装（83 依赖）+ `runTask` 2 步冒烟在 alpha.20 基线实测过 |
| publish 预检 | 在 tag `v0.1.0-alpha.24` 干净检出上：HEAD=tag、`publishConfig` 合法、版本未冲突，**仅 401**；在 master（领先 tag 14 个提交）上则同时报 HEAD≠tag |
| 解除条件 | ① 一枚有 `@omniharness` scope publish 权限的 npm token；② 版本选择（alpha.22 = 与 app 已 vendor 一致；alpha.23 tag 已就绪，含 M77–M83，需重新 vendor app） |

> 集成冒烟（2026-11-15）：`examples/headless.mjs`、`examples/embed.mjs`（工作台经 `SafePort`
> 选端口）、`npm run web:sse:smoke`（SSE 6 帧：assistant/question/session_meta/tool_call/
> tool_result/user）全部通过；Markdown 相对链接 27 文件 0 悬空、30 个 npm script 的文件目标 0 缺失。

## 1. 发布前

1. `npm run verify` —— 16 道门禁全绿（typecheck×2 / clean:tsc / boundary / arch / style /
   maturity / wiring / build / coverage / doc / stress / api / view / plan / cross）。
2. `npm run publish:check` —— 必须转绿（token 验真 + `publishConfig` + CHANGELOG 本版本段 + 版本冲突 +
   **HEAD 与 `v<version>` tag 一致**）。tag 冻结在宿主 `vendorKernel` 实际消费的提交；
   HEAD 若只多出发布后记账提交，按提示 `git checkout <tag>` 再发布。
3. **版本与 tag 对齐**：若 HEAD 已领先 `v*` tag（用 `git describe --tags` 看），先走 §4 的
   版本收尾，避免「包内容 ≠ tag」。
4. 打包含烟（可选但推荐）：`npm pack --pack-destination .tmp` → 空目录
   `npm install <tgz>` → `OmniKernel.create()` + `runTask()` 跑通。

## 2. 发布

```bash
npm run verify
npm run publish:check
npm publish --tag alpha        # publishConfig 已钉 access=public + tag=alpha
npm view @omniharness/kernel@<version> version   # 回读确认
```

> 纪律：`publish` 成功后才把 ROADMAP §7 的「发布就绪」改成「已发布（带 registry 回读）」；
> 失败不记账。

> **当前只有两条合法路径（2026-11-15，alpha.24 tag 已就绪）**：
>
> - **只发 alpha.22**：`git checkout v0.1.0-alpha.22` → `npm ci` → `npm run verify` →
>   `npm run publish:check`（应只剩 token 401）→ `npm publish --tag alpha` → `npm view` 回读。
>   **不要**在 master 上发布（内容 ≠ tag）。
> - **发 alpha.23（含 M77–M80）**：在 master 先走 §4 版本收尾（bump + CHANGELOG + tag）→
>   `npm run verify` → `npm run publish:check` → `npm publish --tag alpha` → 回读 → app
>   `npm run kernel:vendor -- <tgz>` 并回归 → §6/§7 记账。

## 3. 应用侧升级（本仓之外）

```bash
cd ../omniharness-app
npm run kernel:vendor -- <tgz>     # 重建 vendor 依赖 + 生成对接面
# 钉版本：package.json @omniharness/kernel → file:vendor/...
npm run verify                     # kernel:check + typecheck×3 + web:test + build + smoke + desktop
```

回归通过后：app 仓一个 commit → 本仓 ROADMAP §6 追加一行 `m2-consumer`（日期 / app commit /
kernel:check 数字 / 用例数）→ §7 该版本行补「app 已 vendored 升级」。

## 4. 版本收尾（发布前后一致）

1. `package.json` / `package-lock.json` 版本号 +1；
2. `CHANGELOG.md` 顶部加同版本段（只写已发生的事）；
3. `git commit -m "chore(release): 0.1.0-alpha.N"`；
4. `git tag -a v0.1.0-alpha.N -m "..."`；
5. 跑 `npm run doc:check`（README/BOUNDARY 计数）与 `npm run plan:check`（账实一致）。

## 5. 失败处置

| 症状 | 含义 | 动作 |
| ---- | ---- | ---- |
| `HTTP 401`（publish:check） | token 失效/撤销 | `npm login` 或换 token 后重跑 |
| `E404 PUT`（publish） | scope 无发布权限 / scope 不存在 | 在 npm 创建 `@omniharness` 组织并把账号加入；token 勾选 publish |
| `publishConfig` 红 | 被误改（tag/access） | 恢复 `access: public` + `tag: alpha` |
| 版本冲突 | 该版本已存在 | 按 §4 升版本；**不要**强推覆盖 |






