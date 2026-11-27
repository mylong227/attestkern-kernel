# state-machine-fix

订单状态机（`src/machine.js` 的 `OrderMachine`）+ 守卫注册表（`src/guards.js` 的 `GUARDS`）+
审计日志（`src/audit.js` 的 `AuditLog`）。当前实现宽松且有缺口，要改为 fail-closed 并补全审计。

## 状态与转移

状态：`draft` / `pending` / `paid` / `shipped` / `cancelled` / `refunded`。

事件（合法边，guard 可选）：

| event  | from     | to        | guard          |
|--------|----------|-----------|----------------|
| submit | draft    | pending   |                |
| pay    | pending  | paid      | positiveAmount |
| cancel | draft    | cancelled |                |
| cancel | pending  | cancelled |                |
| ship   | paid     | shipped   |                |
| refund | paid     | refunded  | refundable（缺失，要补） |

**表里残留一条非法边 `{ event:'pay', from:'cancelled', to:'paid' }`——已取消订单不允许再支付，
必须删除；删除后它按「未声明转移」拒绝。**

## API 契约（验收按此逐条断言）

- `new OrderMachine(audit)`：初始 `state = 'draft'`；`audit` 是 `AuditLog` 实例。
- `machine.step(event, payload)`：
  - 无 `{from: 当前状态, event}` 匹配边 → 抛 `IllegalTransition`，message 含
    `from=<state> to=<to> event=<event> reason=undeclared`；`<to>` 取该事件任一已声明边的 `to`
    （事件完全未声明时为 `none`）。
  - 有边且声明了 guard：`GUARDS[guard]({ state, event, payload })` 返回 `true` 放行；返回字符串
    为拒绝理由 → 抛 `IllegalTransition`，message 含 `from= to= event= reason=<理由>`。
  - 放行：`state` 变为边的 `to`，`audit.recordAccept({ from, to, event })`，返回
    `{ ok: true, from, to }`。
- `IllegalTransition`：`Error` 子类，`name === 'IllegalTransition'`，由 `machine.js` 导出。
- `GUARDS`（guards.js 导出，对象）：键为守卫名，值为 `(context) => true | 拒绝理由字符串`。
  现有 `positiveAmount` 要求 `payload.amount > 0`（拒绝理由含 `amount`）；要**新增** `refundable`：
  要求 `state === 'paid'` 且 `payload.amount > 0`，拒绝理由需含 `amount`。
- `AuditLog`（audit.js 导出）：
  - `recordAccept({ from, to, event })` → push `{ kind:'accept', seq, from, to, event }`。
  - `recordReject({ from, to, event, reason })` → push `{ kind:'reject', seq, from, to, event, reason }`。
    **当前是空操作（bug），要修**：每一次拒绝（未声明 + 守卫拒绝）都必须同步记录。
  - `seq` 从 1 起对全部条目连续递增；同 tick 连续多次 step 的审计顺序与调用顺序一致
    （记录必须是同步 push，不允许异步攒批）。
  - `rejections()` / `accepted()` / `all()` 返回条目副本数组。

## 验收命令

`node verify.mjs`（仓库根执行）：重放合法序列、三条非法序列（断言抛错文案含 from/to）、
守卫拒绝、同 tick 顺序、审计条目数量与内容。
