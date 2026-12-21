# 扩展与自治（extensions-autonomy）

## 责任

装载明确启用的技能与插件，管理扩展能力的可用范围。

## 不变量

注册不能隐式扩大授权。扩展提供的工具继续经过统一执行链。缺失必需依赖时不得报告安装成功。

## 入口

宿主通过 `AttestKernel.create` 传入已选择的能力。插件登记实现见 `src/kernel/plugin/pluginRegistry.ts`。内部注册表不作为 SDK 入口。

## 配置

`config.skills` 传入技能集合。工作区发现的扩展还要受宿主信任与审批策略限制。

## 测试

核对插件登记、重复项和配置档位的可见范围。

```sh
npm test -- tests/unit/pluginRegistry.test.ts tests/coverage/adapters/pluginRegistryProfile.test.ts
```
