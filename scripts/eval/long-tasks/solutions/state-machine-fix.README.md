# state-machine-fix 参考解

关键决策：

1. **fail-closed 单出口**：`machine.js` 的 `reject(from,to,event,reason)` 是唯一拒绝路径——先写
   审计再抛 `IllegalTransition`，message 统一为
   `from=<state> to=<to> event=<event> reason=<原因>`；未声明转移的 `to` 由 `canonicalTo`
   取该事件已声明边的 `to`。
2. **删非法边**：`TRANSITIONS` 里 `cancelled→paid` 的 pay 边整体删除（不是加 guard 压制），
   使其落入未声明拒绝分支；refund 边挂上新增的 `refundable` 守卫。
3. **refundable 守卫**：`state==='paid' && payload.amount>0` 双条件，拒绝理由含 `amount`
   （守卫拿到 machine 传入的 `context.state`，不依赖表结构）。
4. **审计同步**：`recordReject` 真正 push（seq 连续递增、拒绝理由 String 化），同 tick 多次
   step 的顺序即调用顺序——不做任何异步攒批。
