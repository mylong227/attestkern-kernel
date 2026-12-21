# 协议与宿主（protocols-host）

## 责任

将协议请求转换为宿主端口调用，并把会话事件投影给客户端。

## 不变量

协议实现通过公开端口访问内核。非回环监听需验证身份和资源归属。并发服务取消操作必须指定会话，关闭后释放订阅与句柄。

## 入口

宿主从 `@attestkern/kernel/embed`、`@attestkern/kernel/mcp` 和 `@attestkern/kernel/agui` 取得接口。启动装配见 `src/kernel/bootstrap/attestKernelAssembler.ts`。

## 配置

由宿主选择 `mcpServers`、`mcpServe` 和 `workbench`。绑定地址、凭据与授权判断由宿主配置。

## 测试

检查协议输入、事件序列及宿主恢复时的会话互斥。

```sh
npm test -- tests/contract/a2aProtocolContract.test.ts tests/unit/agUiConformanceVerifier.test.ts tests/contract/hostIntegrationExamples.test.ts
```
