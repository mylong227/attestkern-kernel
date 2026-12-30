# P1 第四批实施记录 · 协议与插件

[需求与验收清单](p1/04-protocols-plugins.md) · [逐方法兼容表与 39 项差异](PROTOCOL_COMPATIBILITY.md) · [SDK](API.md)

## R44 · 如何判断一个方法能否使用

版本以本仓声明和本机实际安装为准。每一行都限定方向、传输和后端。先查部署条件，再看对应的通过或拒绝用例。已识别的方法名、客户端能构造请求、服务器声明能力、真实请求成功是四种不同的证据。

| 入口 | 实际覆盖 | 仍有限制 |
|---|---|---|
| MCP 2026-07-28 | 本地 HTTP 主机切换有无资源与提示后端，核对发现、请求头与正文、版本、列表、读取和错误。技能、任务、订阅和多轮输入另有受控后端 | 默认宿主仅发现工具和扩展容器。扩展容器存在不能证明已安装技能或任务。单次 HTTP 调用无法按客户端 ID 取消，通知返回 202 后原调用仍会完成一次。直接 RPC 按归属取消、订阅断连清理分别验证。文本端口未承诺图片、音频、嵌入资源或二进制输出 |
| ACP v1 | 双向流连接到真实内核。`load` 回放，`resume` 不回放，两者都不重复执行。认证、权限请求与取消另由协议夹具核对 | 连接存活、客户端声明和审批上下文仍须满足。未运行外部编辑器 |
| A2A 1.0 | 通过 `serveA2a` 获取卡片，真实发送、列表、查询和取消。取消后再次取消返回 `-32002`，晚到的模型响应不能覆盖取消结果 | 流式发送、订阅、推送配置、扩展卡片可识别，当前服务明确拒绝 |
| AG-UI | 以固定的 31 个事件类型核对范围。验证运行始末、并发工具各自的开始、参数、结束与结果。派发前、执行中、终态后分别取消。读取挂起时也能收尾，工具结果未知时补显示结果及活动结束，清理失败不产生第二个终态 | 收尾只影响展示，底层运行器仍须响应取消。事件名通过检查不等于具备独立发出该事件的能力。不声称实现所有分块事件或完整第三方 Schema 校验 |
| 工作台 | 复用第三批 R16 的实际 SSE 快照、问题、重连、重置与退订测试 | 断开只停止观察，不能代替取消正在执行的任务。该入口不参加 MCP 计分 |

### 怎样重跑及核对

在同一工作区、同一临时目录环境下执行。下例中的 `$output` 指向工程外的专用缓存目录。每次 CLI 创建独立的 `run-…` 子目录，最后一步使用本次控制台输出的完整路径。重新生成表格会覆盖 [兼容表](PROTOCOL_COMPATIBILITY.md)，基线不随之修改。

```powershell
npm.cmd run build
npm.cmd run conformance:run -- --output-dir=$output
node scripts/protocolReport.ts $runDirectory
```

1. [构建记录](../scripts/conformanceBuild.ts)核对编译前后源码、默认值、包与编译配置，将输入、实际运行文件的摘要及 Node 版本写入系统临时目录。修改源码、替换生成文件或清空记录后先重新构建。摘要用于识别运行材料，不提供签名或供应链认证。
2. [实机运行器](../scripts/conformanceRun.ts)在本地启动无外部模型的 MCP 服务。保留各场景的 `checks.json` 及 `evidence.json`，后者只含运行身份、检查坐标、状态和计分。外部 `--url` 结果不得用作本地部署报告。不要将原始输出目录提交到仓库。
3. [报告生成器](../scripts/protocolReport.ts)再次核对当前构建、基础提交、要求文件、基线、逐条位置、失败诊断与测试结果。按[操作清单](../scripts/protocolCases.ts)实际运行对应测试，检查每项声明都有归属。没有实测支持的组合单列。基线名称中保留初次生成时的版本 `0.2.0-alpha.12`，本次执行器为 `0.2.0`。
4. 只取要求集中指定的 37 个 server 场景。原始行按场景和出现顺序保留。先核对每个场景的完整计分 ID 多重集，再由 `ConformanceProjection` 聚合。113 条记录中有 1 条信息和 2 条跳过。75 个唯一计分 ID 有 36 个成功、34 个失败及 5 个警告。失败和警告均保留在 39 项差异中。官方 CLI 退出 1，仓库守卫按原冻结基线核验通过。没有把预期失败计成协议成功。
5. [基线守卫](../tests/unit/conformanceBaselineGuard.test.ts)分别验证缺项、额外失败、预期失败转通过和要求集变化。[投影测试](../tests/unit/conformanceProjection.test.ts)验证重复、跳过、信息和未知状态。[构建反例](../tests/unit/conformanceBuild.test.ts)验证同长度替换和构建中漂移。基线改变需保留旧观察、重新复核每个 ID 及其场景，不用更新基线掩盖差异。

## R45 · 插件升级与恢复

### 宿主如何发起升级

现有安装必须有可验证的发布记录。宿主显式启用 `plugin.enabled` 并给出允许的权限上限。`localDir` 只能由可信管理员选取，目录结构为 `<localDir>/demo/attestkern.plugin.json` 和插件入口。不要将插件自身或模型返回的路径直接当作可信本地来源。使用索引文件时仍按来源规则判定是否需要 Worker。

```ts
const stack = kernel.config.pluginStack;
if (stack?.previewUpgrade && stack.upgrade) {
  const source = { localDir: trustedReleaseDirectory };
  const preview = await stack.previewUpgrade('demo', source);
  // requestApproval 是宿主实现的交互，展示完整预览，由操作者独立决定。
  const decision = await requestApproval(preview);
  if (decision.accepted) {
    await stack.upgrade('demo', {
      digest: preview.digest,
      expiresAt: decision.expiresAt,
      approvedPermissions: decision.approvedPermissions,
    }, source);
  }
}
```

`expiresAt` 是 Unix 毫秒。宿主负责授权审批人和保管决定。摘要绑定操作内容，不能作为鉴别审批人身份的凭证。宿主不能把预览中的新增权限直接作为已批准值。宿主上限、实际批准集合和插件声明必须分别成立。拒绝时无需调用升级。

| [本地示例](../tests/contract/pluginUpgradeHost.test.ts) | 升级前 | 候选与批准后 |
|---|---|---|
| 名称和版本 | demo，1 | demo，2。同版本不同字节也需新预览 |
| 权限与 RPC | 无新增权限，无注册方法 | 明确批准 `rpc.register`，管理器内登记 `demo.read`。SDK 句柄不提供外部 RPC 分发接口 |
| 工具 | `demo_tool` 描述为 1 | 同名仅一个处理器，描述为 2 |
| 数据 | `v1`，`old.json` 内 visits 为 3 | `v2`，将 old 改名 new，值保持 3，旧键消失 |
| 拒绝与重启 | 拒绝时版本 1 仍响应 | 重新创建内核后仍只装载版本 2，再次加载不重复注册 |

### 哪些变化会阻止自动执行

- [预览](../src/contracts/ports/plugin/pluginUpgradePreview.ts)列出现版与候选的来源、版本、入口、制品摘要、签名状态，权限增删、保留、未知和拒绝项，以及工具、RPC、在途数量、后端和数据恢复方式。旧清单没有 `compatibility` 时标为 `legacy`，`plugin.requireCompatibility` 默认关闭，设为 `true` 后安装、升级、启动、组合和回退都拒绝缺少兼容声明的插件。声明时宿主包版本与 `API_VERSION` 都必须精确相符。
- [制品读取](../src/kernel/plugin/pluginArtifacts.ts)限制总量 64 MiB 和 4096 个条目，拒绝链接或非常规文件。最终制品的父目录、补写的清单和 `package.json` 也计入上限。获取运行锁后再核对一次批准代次，等待期间记录消失或改变则停止加载，见[制品边界验证](../tests/unit/pluginReleaseIntegrity.test.ts)。清单验签与实际制品字节核对分开。批准失效、目标代次改变、候选替换、宿主策略摘要变化或数据变化时，重新预览。没有可核验旧代次的早期安装不能直接走自动升级。
- [数据迁移](../src/kernel/plugin/pluginUpgrade.ts)仅处理受管插件目录下合法的 JSON 键。相同数据版本不迁移。`migration.from` 必须匹配，`rename` 在副本上改名且不得覆盖目标键，`remove` 需要保留备份。版本变化但没有可解释的迁移路径时拒绝。插件自行操作的数据库、网络请求及其他外部副作用需要人工对账。
- 宿主授权区分安装目录和名称，并核对受管数据根。普通工作区扫描不能转为可信安装来源。缺少制品绑定的旧信任或裸目录无法直接在宿主内导入，只可按 Worker 策略处理。升级前从可信源重新安装并核准。离线包解包和注册表应使用同一宿主根，解包不能替代受管版本升级。
- `plugin.only` 同时约束启动、预览、升级和组合。当前栈有其他管理操作时拒绝并发变更，关闭后拒绝新请求并等待在途操作。插件完成健康检查和登记复核后才能接单。旧插件视图不能注销新实例的工具。
- 本地可信插件在宿主进程执行，版本间按独立制品位置装载。停止接单后等待在途调用和清理，有超时保护。宿主内同步阻塞、插件私下建立的句柄及外部系统无法依靠 Promise 超时强制回收。[Worker 测试](../tests/integration/pluginWorkerUpgrade.test.ts)启动真实子进程核对实际导出和健康检查。停机无法确认时保留隔离，不并行启动另一代。未验证所有操作系统级沙箱。
- 受管版本的工具和 RPC 不能在启动后扩大登记范围。当前清单不包含可回收的共享服务声明，受管插件不得向宿主容器写入共享服务。已有的直接注册接口不改变。

整栈关闭开始后，[插件管理器](../src/kernel/plugin/pluginManager.ts)先停止所有实例接单，再按注册逆序逐个清理。单个停机超时或注销失败不会阻断其他实例，未完成的实例保留运行锁。调用方可再次执行 `disposeAll()` 等待原清理任务或重试未完成的注销，不会重新执行已启动的清理回调，也不能重新开放管理入口。参见[生命周期反例](../tests/unit/pluginUpgradeLifecycle.test.ts)和[宿主关闭测试](../tests/contract/pluginUpgradeHost.test.ts)。

### 五类故障与恢复结果

[切换协调](../src/kernel/plugin/pluginUpgrade.ts)在变更前记录阶段。[恢复存储](../src/kernel/plugin/pluginReleaseStore.ts)在普通装载前核对尚未结束的操作。切换锁与运行锁按安装范围和插件名区分，锁冲突不能继续切换。

| 中断点 | 已验证的处理 | 核对内容 |
|---|---|---|
| 预览或批准被拒 | 保持旧版，候选未导入 | 同版换内容、过期、越权、未知权限、版本不兼容 |
| 迁移或停止期间 | 不覆盖旧目录和旧数据，不重复迁移 | 副本失败、缺少键、在途与卸载超时 |
| 目录或信任记录切换中 | 按日志核对实际目录和代次，证据冲突停止 | 包括两次改名之间、写信任前后的状态 |
| 新版启动或健康检查失败 | 撤销新版工具与 RPC，恢复仍被允许的旧版 | 依赖未就绪、注册不符、健康失败和旧授权已撤销 |
| 提交后清理中断 | 只完成收尾，重启仍为新版 | 旧数据快照保留，允许新版正常写入受管数据，重复启动不增加工具或重复迁移 |

初装中断由[发布记录测试](../tests/unit/pluginReleaseIntegrity.test.ts)验证。尚未切换时可以清除本次未完成的迁移副本。若新版激活期间写入数据后失败，回退时保留 `.interrupted` 目录供核对，旧版继续使用复核过的备份。请勿直接把两代数据合并。

[重启测试](../tests/unit/pluginUpgradeRecovery.test.ts)在受控临时目录构造 8 个中断位置的实际文件和日志，覆盖迁移、停机、准备更换目录、两次代码改名之间、两次数据改名之间、写信任、激活与提交。每个位置连续重新启动两次。证据覆盖存储状态和恢复逻辑，没有进行断电、磁盘损坏或真实跨机压测。部署回退前先停止新升级，完成日志核对。旧宿主不理解数据版本或权限记录时维持停用，不要手动清除日志后启动旧包。

[配置组合测试](../tests/unit/pluginUpgrade.test.ts)以原有 demo 切换至 one、two。第二项启动失败时按逆序撤销，`failed` 为 two，`started` 仍为 demo，`unrestored` 为空。修复候选重试后启用 one、two。再次应用同一组合不重复安装或激活。宿主须同时查看 `missing`、`failed`、`unrestored` 和实际启动集合，未恢复项需人工核对。

### 11 项验收定位

| 编号 | 可重复检查 |
|---|---|
| R44-1、R44-4 | [公开端点与取消](../tests/contract/protocolEvidence.test.ts)、[ACP 双向流](../tests/integration/acpStdioKernel.test.ts)、[AG-UI 工具配对](../tests/unit/agUiConformanceVerifier.test.ts)、[工作台重连](../tests/contract/workbenchRecovery.test.ts) |
| R44-2、R44-3、R44-5 | [逐方法与原始索引](PROTOCOL_COMPATIBILITY.md)、[逐项归因判据](../scripts/protocolFailures.ts)、[计分及基线守卫](../tests/unit/conformanceBaselineGuard.test.ts) |
| R45-1、R45-2、R45-4 | [批准、替换、组合失败与重试](../tests/unit/pluginUpgrade.test.ts)、[同名隔离与严格兼容](../tests/unit/pluginUpgradeIsolation.test.ts)、[拒绝路径](../tests/unit/pluginUpgradeGuards.test.ts) |
| R45-3、R45-5 | [恢复阶段、锁、超时与撤权](../tests/unit/pluginUpgradeRecovery.test.ts)、[加载、清理和并发](../tests/unit/pluginUpgradeLifecycle.test.ts)、[首装与信任锁](../tests/unit/pluginReleaseIntegrity.test.ts) |
| R45-6 | [宿主升级与重启](../tests/contract/pluginUpgradeHost.test.ts)、[工具与 RPC 归属](../tests/unit/pluginUpgrade.test.ts)、[真实 Worker 与离线包](../tests/integration/pluginWorkerUpgrade.test.ts) |
