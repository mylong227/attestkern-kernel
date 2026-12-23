# 纯计算基础（foundation）

## 责任

把序列化、哈希输入规范化和取消状态解释为一致的值。

## 不变量

相同输入生成相同字节。基础层的源码与类型只能引用本层，不能反向读取业务配置、文件或环境。取消原因应随信号传递。

## 入口

内部实现在 `src/foundation/jcs.ts` 与 `src/foundation/stepCancellation.ts`。需要规范化回执的宿主从 `@attestkern/kernel/receipts` 使用 `Jcs`。

## 配置

没有独立配置文件。调用方显式传入待规范化的值和取消信号。不要在这里决定重试或超时策略。

## 测试

核对规范化向量、键序与重复序列化的字节稳定性。

```sh
npm test -- tests/property/jcs.property.test.ts tests/unit/jcsConformance.test.ts
```
