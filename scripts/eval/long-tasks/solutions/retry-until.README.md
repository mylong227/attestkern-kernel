# retry-until 参考解

实现 withRetry(fn, times)：调用 fn()，成功（返回 {ok:true}）即返回该结果；失败（{ok:false}）则重试，最多 times 次；times 次全失败后返回最后一次失败结果。当前未实现。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
