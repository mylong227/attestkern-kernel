# 发布流程

> **一句话**：发布 = 一个可复核的提交 + 一个与包内容一致的 tag + 一次可回读的 registry 发布。
> 前置自检：`npm run publish:check`（token / publishConfig / 版本冲突 / HEAD 与 tag 对齐）。

## 1. 版本策略

- 独立 semver；alpha 阶段 `0.1.0-alpha.N`，发布 tag `alpha`，不使用 `latest`。
- 破坏性变更（含公开符号、子路径、配置默认值）必须在 CHANGELOG 里以 **BREAKING** 标注。
- 应用仓钉版本；内核发版后由应用仓升级并跑全量回归，不在应用仓直接改内核内部。

## 2. 发布前

1. `npm run verify` —— 全量门禁绿灯（typecheck×2 / boundary / arch / style / god / maturity /
   wiring / offpath / test-hygiene / drift / build / coverage / stress / api / view 等
   6 段叶子检查；以 `npm run verify` 实际串联为准）。
2. `npm run clean:tsc` —— 干净检出编译（HEAD 快照；只在发布前跑，不进日常 verify）。
3. `npm run publish:check` —— 必须转绿：
   - npm token 有效；
   - `publishConfig` 与包名正确；
   - 版本未在 registry 存在；
   - HEAD 与 `v<version>` tag 一致（tag 冻结在宿主实际消费的提交）；
   - HEAD 是 `chore(release)` 收尾提交（防 fix/feat 直接打 tag）；
   - `drift:check` 绿（仓内结账场景执行；打包/安装场景跳过）；
   - `rust/Cargo.toml` 的 `[workspace.package] version` 与 `package.json` 一致（随包原生二进制
     的 `--version` 自述取 Cargo 版本，不一致即拒绝）。
4. 打包冒烟由 CI 在空目录安装 tarball 后执行。手工复查：

   ```bash
   npm pack --pack-destination .tmp
   # 空目录
   npm install <tgz>
   node examples/headless.mjs
   ```

## 3. 版本收尾

1. `package.json` / `package-lock.json` / `rust/Cargo.toml`（`[workspace.package]`）版本号 +1；
2. `CHANGELOG.md` 顶部加同版本段（只写已发生的事；不写计划）；
3. `git commit -m "chore(release): 0.1.0-alpha.N"`；
4. `git tag -a v0.1.0-alpha.N -m "..."`。

## 4. 发布

发布前先跑 `npm run publish:check`：它同时核对凭据、`v<version>` tag 与 HEAD 一致、
HEAD 是 `chore(release)` 提交、drift 棘轮为绿，以及 **`dist-tags.<tag>` 是否钉在当前
major.minor 线**（tag 被挪到旧线或缺失都会红——那种状态下 `@alpha` 装到的是旧版本）。

```bash
npm publish --tag alpha
```

发布后立即回读：

```bash
npm view @attestkern/kernel@alpha version dist-tags
```

把版本与回读结果写入 `CHANGELOG.md`（不写进其它文档：会过期的数字不落文档）。

## 5. 发布后验证

- 空目录 `npm install @attestkern/kernel@alpha`，跑 `AttestKernel.create()` + `runTask()`；
- 跑 `node examples/headless.mjs`；
- 任一步失败：先修内核，再发下一个 alpha；不原地覆盖已发布版本。

## 6. 本仓发布顺序

```text
内核：verify → tag → publish → 回读
```

验证范围仅限本仓代码，不探测兄弟目录或消费仓。

## 7. CI

- Ubuntu/Windows 全量验证和装包冒烟，Ubuntu 加跑容器探针。
- 仓内 [Rust 工程](../rust/README.md) 自动构建；CI 只检出本仓。

发布不自动化：需人工确认 token、tag 与版本号三者一致。
