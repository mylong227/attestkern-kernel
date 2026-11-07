// 任务：实现 EventEmitter（规格见 README，尤其 off-inside-handler 语义）。
class EventEmitter {
  on(event, fn) { throw new Error("未实现"); }
  off(event, fn) { throw new Error("未实现"); }
  once(event, fn) { throw new Error("未实现"); }
  emit(event, ...args) { throw new Error("未实现"); }
}

module.exports = { EventEmitter };
