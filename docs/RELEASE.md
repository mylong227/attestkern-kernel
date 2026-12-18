# 发布流程

> **一句话**：发布 = 一个可复核的提交 + 一个与包内容一致的 tag + 一次可回读的 registry 发布。
> 前置自检：`npm run publish:check`（token / publishConfig / 版本冲突 / HEAD 与 tag 对齐）。

## 1. 版本策略

- 独立 semver；alpha 阶段 `0.1.0-alpha.N`，发布 tag `alpha`，不使用 `latest`。
- 破坏性变更（含公开符号、子路径、配置默认值）必须在 CHANGELOG 里以 **BREAKING** 标注。
- 应用仓钉版本；内核发版后由应用仓升级并跑全量回归，不在应用仓直接改内核内部。

## 2. 发布前

1. `npm run verify` —— 全量门禁绿灯（typecheck×2 / boundary / arch / style / god / maturity /
   wiring / offpath / test-hygiene / drift / build / conformance / coverage / stress / api / view 等
   7 段检查；以 `npm run verify` 实际串联为准）。
2. `npm run clean:tsc` —— 干净检出编译（HEAD 快照；只在发布前跑，不进日常 verify）。
3. `npm run publish:check` —— 必须转绿：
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

   清单记录 SPDX SBOM、tarball 的 SHA-256 与实测大小；任一产物被替换或大小不符即红。生成阶段会
   拒绝路径逃逸文件名、`npm pack` 回报大小与实测不一致、非法时间与无法自验的签名。签名输入是
   去掉 `signature` 后的 JCS 规范化清单，不依赖 JSON 属性顺序。带 `--public-key` 时还必须验证
   清单 Ed25519 签名与调用方带外钉住的 SPKI 公钥一致，不能只自签自证。
   CI 与发布评审应留存清单里的两个 digest，供安装方复核 tarball 来源。
5. 各平台从同一提交在干净目录执行 `npm run native:build` 和 `npm run native:check`。仅合并已核验的当前版本产物，避免混入工作区旧文件。CI 安装候选包后逐字节核对 native 目录，复查当前平台 CLI、Node-API 与包版本并记录 SHA-256。各平台单独打包的冒烟结果不代表同一发布包，发布前还需在目标平台复核最终包的摘要及安装结果。手工复查：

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

- Ubuntu/Windows/macOS 三平台全量验证和装包冒烟，Ubuntu 加跑容器探针。
- 仓内 [Rust 工程](../rust/README.md) 自动构建；CI 只检出本仓。
- 所有 `uses:` 固定到完整 commit SHA（随注释记版本），避免可变 major tag 被劫持——供应链
  可复核的最小前提（CR §3.4）。
- CodeQL（JS/TS + Rust）与 dependabot（npm/cargo/actions）各自独立：前者上传安全告警到
  Security 面板（不阻断 verify，避免与三平台全量门禁重复计费），后者每周开升级 PR。
- npm 依赖在 verify 中做双层审计：`npm audit --omit=dev`（advisories）与 `npm audit signatures`
  （签名完整性），均指向官方 registry。

发布不自动化：需人工确认 token、tag 与版本号三者一致；provenance/SLSA 签名发布待接入 CI OIDC
后启用（届时清单的 digest 将与 provenance 绑定）。
