// util barrel（任务：改造为 deprecated 转发壳，re-export ../strings 与 ../numbers）。
module.exports = { ...require('./stringkit'), ...require('./numbers') };
