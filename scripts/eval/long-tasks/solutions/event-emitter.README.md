# event-emitter 参考解

实现 EventEmitter：on(event, fn) 订阅、off(event, fn) 退订、once(event, fn) 单次订阅、emit(event, ...args) 触发（返回是否有订阅者）。要求：处理器内 off 自己不得破坏本轮其余处理器执行。当前未实现。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
