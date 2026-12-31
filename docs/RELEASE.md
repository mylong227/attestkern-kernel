# 发布流程

> **一句话**：发布 = 一个可复核的提交 + 一个与包内容一致的 tag + 一次可回读的 registry 发布。
> 前置自检：`npm run publish:check`（token / publishConfig / 版本冲突 / HEAD 与 tag 对齐）。

## 1. 版本策略

- 独立 semver；alpha 阶段 `0.1.0-alpha.N`，发布 tag `alpha`，不使用 `latest`。
- 破坏性变更（含公开符号、子路径、配置默认值）必须在 CHANGELOG 里以 **BREAKING** 标注。
- 应用仓钉版本；内核发版后由应用仓升级并跑全量回归，不在应用仓直接改内核内部。

## 2. 准备发布提交

1. 同步修改 `package.json`、`package-lock.json`、`rust/Cargo.toml` 的 `[workspace.package]` 和 `rust/Cargo.lock` 中三个工作区包的版本。按锁文件重建原生组件，核对命令行版本。
2. 按[模块变更评审](CONVERGENCE.md#模块变更评审)复核接口迁移、兼容期和存量例外，在 `CHANGELOG.md` 顶部记录本版本已交付的变更。涉及旧入口时，在[已退役入口](API.md#已退役入口alpha66-之后)与 `CHANGELOG.md` 列出旧名、替代入口和移除版本；用户明确要求立即移除时不再预留兼容期。以实际发布包的导出和类型声明判定已发布范围，单列仅开发版存在的用法。
3. 使用 `chore(release): 0.1.0-alpha.N` 格式提交，替换为实际版本号。

## 3. 验证与打标签

1. 从候选提交按锁文件安装依赖，运行 `npm run verify` 并核对整链退出码。具体顺序由 `package.json` 的
   `verify` 及其子命令定义。变异守卫、覆盖率和压力测试都要通过。对照[模块手册](modules/README.md)和
   [覆盖率决策](adr/ADR-008-coverage-evidence.md)复核变更涉及的模块、测试和豁免。
   `npm run docs:modules:check` 会检查模块说明与索引。更新生成物后必须重新验证候选提交。
2. `npm run clean:tsc` —— 干净检出编译（HEAD 快照；只在发布前跑，不进日常 verify）。
3. 验证通过后在同一提交上执行 `git tag -a v0.1.0-alpha.N -m "..."`，替换为实际版本号。随后运行 `npm run publish:check` 核对以下条件。
   - npm token 有效；
   - `publishConfig` 与包名正确；
   - 版本未在 registry 存在；
   - HEAD 与 `v<version>` tag 一致（tag 冻结在宿主实际消费的提交）；
   - HEAD 是 `chore(release)` 收尾提交（防 fix/feat 直接打 tag）；
   - `drift:check` 绿（仓内结账场景执行；打包/安装场景跳过）；
   - `rust/Cargo.toml` 的 `[workspace.package] version` 与 `package.json` 一致（随包原生二进制
     的 `--version` 自述取 Cargo 版本，不一致即拒绝）；
   - `package-lock.json` 根包版本与 `package.json` 一致——版本号只有一个主源，
     `npm ci` 装出的依赖树必须与包自述同版本（CR §3.4 版本单一主源）。
4. 生成可复核的发布清单（SBOM + tarball digest）：

   ```bash
   npm run release:attest                         # 生成 SPDX + tarball digest 清单
   node scripts/releaseAttestation.ts --key <pem> # 追加 Ed25519 发布签名
   node scripts/releaseAttestation.ts --verify .tmp/release-attest --public-key <pem> # 钉住公钥复核
   ```

   CI 留存 SPDX SBOM 和 tarball 的 SHA-256 与大小。生成时拒绝路径逃逸、包大小不符、非法时间和无效签名。
   签名覆盖去掉 `signature` 后的 JCS 规范化清单。用 `--public-key` 和带外确认的 SPKI 公钥验证 Ed25519 签名。
5. CI 合并同一提交通过 `native:build`、`native:check` 的三份产物。三个平台安装同一份 tgz，核对提交、包与原生文件摘要、CLI 和 Node-API 版本并运行示例。确认三项 `candidate-install` 通过，将 `CANDIDATE` 设为下载产物的绝对目录。发布原包，禁止重新打包。

   ```bash
   test "$(cat "$CANDIDATE/source.txt")" = "$(git rev-parse HEAD)"
   node scripts/releaseAttestation.ts --verify "$CANDIDATE"
   # 切到空目录
   npm install "$CANDIDATE"/*.tgz
   node node_modules/@attestkern/kernel/examples/headless.mjs
   ```

## 4. 发布

发布前先跑 `npm run publish:check`：它同时核对凭据、`v<version>` tag 与 HEAD 一致、
HEAD 是 `chore(release)` 提交、drift 棘轮为绿，以及 **`dist-tags.<tag>` 是否钉在当前
major.minor 线**（tag 被挪到旧线或缺失都会红——那种状态下 `@alpha` 装到的是旧版本）。

```bash
npm publish "$CANDIDATE"/*.tgz --tag alpha
```

发布后立即回读：

```bash
npm view @attestkern/kernel@alpha version dist-tags
```

把版本与回读结果写入 `CHANGELOG.md`。候选包不会使弃用公告生效。若选择过渡兼容，正式发布并公告后在 [API 手册](API.md#已退役入口alpha66-之后)记录每组替代发布、弃用公告版本与最早移除版本；用户明确要求直接移除的入口不再预留兼容期，在已退役入口登记实际删除的版本或提交。不要把会变化的 npm 标签作为版本依据。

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

- Ubuntu/Windows/macOS 三平台全量验证和装包冒烟，Ubuntu 加跑容器探针。
- 仓内 [Rust 工程](../rust/README.md) 自动构建；CI 只检出本仓。
- 所有 `uses:` 固定到完整 commit SHA（随注释记版本），避免可变 major tag 被劫持——供应链
  可复核的最小前提（CR §3.4）。
- CodeQL（JS/TS + Rust）与 dependabot（npm/cargo/actions）各自独立：前者上传安全告警到
  Security 面板（不阻断 verify，避免与三平台全量门禁重复计费），后者每周开升级 PR。
- CI 的依赖审计独立于本地 `npm run verify`。检查工作流中的 `npm audit --omit=dev` 与
  `npm audit signatures` 结果，分别核对已知风险和签名。

主分支推送后，三端同包验收通过才由独立的 `candidate-provenance` 任务用 GitHub OIDC 签发来源证明。
核验原包、清单、SBOM、提交和原生摘要后保留 `provenance-<SHA>`。发布前仍须人工核对 token、tag 和版本号。
