# 协议与宿主（protocols-host）

## 责任

将协议请求转换为宿主端口调用，并把会话事件投影给客户端。

## 不变量

协议实现通过公开端口访问内核。非回环监听需验证身份和资源归属。并发服务取消操作必须指定会话，关闭后释放订阅与句柄。

## 入口

宿主从 `@attestkern/kernel/embed`、`@attestkern/kernel/mcp` 和 `@attestkern/kernel/agui` 取得接口。启动装配见 `src/kernel/bootstrap/attestKernelAssembler.ts`。

MCP、A2A、AG-UI 和 ACP 通过宿主与代理端口接入。ACP 客户端审批模式只直接放行只读集合，其余请求交由客户端裁决。自动模式明确声明全部放行，仍受危险组合检查。工作台由[宿主工厂](../../src/kernel/composition/workbenchHostFactory.ts)装配，[WorkbenchHost](../../src/contracts/ports/host/workbenchHost.ts) 提供鉴权、环境、日志、端口、地址格式和审计包验证。请求处理不直接引用内核的安全或回执实现。

MCP 用 SDK 客户端连服务端，A2A 通过本机 HTTP 核对任务恢复和取消，AG-UI 与工作台核对 HTTP 事件流。ACP 以双向字节流连接两端的生产传输实现，核对协商、建会和两次提示，未启动外部编辑器。

## 配置

由宿主选择 `mcpServers`、`mcpServe` 和 `workbench`。绑定地址、凭据与授权判断由宿主配置。

## 测试

检查协议输入、事件序列及宿主恢复时的会话互斥。[包外问答协议演练](../API_CONSUMERS.md#三项扩展演练)验证 RPC 方法注册、权限拒绝和卸载回收。

```sh
npm test -- tests/contract/a2aProtocolContract.test.ts tests/unit/agUiConformanceVerifier.test.ts tests/contract/hostIntegrationExamples.test.ts tests/contract/sdkPackage.test.ts tests/integration/mcpTasksKernel.test.ts tests/integration/latestProtocolKernel.test.ts tests/contract/aguiServeWiring.test.ts tests/integration/acpStdioKernel.test.ts tests/contract/workbenchBridge.test.ts tests/unit/moduleDependencyMatrix.test.ts
```
