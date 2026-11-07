# migration-chain 参考解

state.json 是 v1 数据。migrations/ 下有 001/002/003 三个迁移（JSON 数组，每项为 {op:"rename",from,to} 或 {op:"set",path,value}）。src/index.js 当前只应用了 001，请按文件名顺序应用全部迁移并写出 out/final.json（同时把 data 版本字段 version 更新为 4）。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
