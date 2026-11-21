# 发布手册（alpha 通道）

> 目的：把「发布一次」从口头流程变成可执行清单。**alpha.37 已公开发布（见 §0）**；
> 后续版本按 §1→§2 执行。机检入口：`npm run publish:check`。

## 0. 当前状态（2026-11-21，alpha.37 已发布）

| 项 | 结果 |
| ---- | ---- |
| 包 | `@omniharness/kernel@0.1.0-alpha.37` —— npmjs 公开，`dist-tags` `latest` 与 `alpha` 均指向该版本 |
| registry 回读 | `npm view @omniharness/kernel dist-tags`；npm `gitHead = 85422e7`；tarball `kernel-0.1.0-alpha.37.tgz`（14,005,290 B） |
| 安装/冒烟 | 空目录 `npm install @omniharness/kernel@alpha` 实测（107 包）+ `OmniKernel.create` / `Runtime` 导入通过 |
| 门禁 | `verify` 17 门全绿（387 文件 / 1,742 用例声明 + 压力 9/24；plan 120 里程碑 / 193 判据）；公开面 60/60；src 168,008 / 168,500 |
| tag 口径 | `v0.1.0-alpha.37 = d8d9ce7`（发版提交）；发布时 HEAD = `85422e7`——差异仅文档 + `vitest.config.ts`，`src` 零差异。**下次发布先 `git checkout v<version>` 再 build/publish** |
| 发布流程 | npmjs 账号 `mylong228` → org `omniharness` → Granular Token（Read/Write + Bypass 2FA）→ `npm publish --tag alpha` |

> 集成冒烟（2026-11-15）：`examples/headless.mjs`、`examples/embed.mjs`（工作台经 `SafePort`
> 选端口）、`npm run web:sse:smoke`（SSE 6 帧：assistant/question/session_meta/tool_call/
> tool_result/user）全部通过；Markdown 相对链接 27 文件 0 悬空、30 个 npm script 的文件目标 0 缺失。

## 1. 发布前

1. `npm run verify` —— 17 道门禁全绿（typecheck / typecheck:tests / clean:tsc / boundary / arch /
   style / maturity / wiring / build / coverage / doc / typecheck:scripts / stress / api / view / plan / cross）。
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

> **发布前必须让 HEAD = tag（2026-11-21 实测教训）**：alpha.37 发布时 HEAD 已领先
> `v0.1.0-alpha.37` 4 个提交（仅文档 + `vitest.config.ts`，`src` 零差异），npm `gitHead`
> 因此指向 `85422e7` 而非 tag 提交 `d8d9ce7`——本次已如实记账（§0 / ROADMAP §7），
> **后续不再例外**：`git checkout v<version>`（或 `git describe --tags --exact-match` 确认）
> 后再 build/publish。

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
5. 跑 `npm run doc:check`（README/BOUNDARY 计数）与 `npm run plan:check`（账实一致）；
6. 发布后 `npm view` 回读并把版本行/证据补进 ROADMAP §7（「已发布（带 registry 回读）」）。

## 5. 失败处置

| 症状 | 含义 | 动作 |
| ---- | ---- | ---- |
| `HTTP 401`（publish:check） | token 失效/撤销 | `npm login` 或换 token 后重跑 |
| `E404 PUT`（publish） | scope 无发布权限 / scope 不存在 | 在 npm 创建 `@omniharness` 组织并把账号加入；token 勾选 publish |
| `publishConfig` 红 | 被误改（tag/access） | 恢复 `access: public` + `tag: alpha` |
| 版本冲突 | 该版本已存在 | 按 §4 升版本；**不要**强推覆盖 |






