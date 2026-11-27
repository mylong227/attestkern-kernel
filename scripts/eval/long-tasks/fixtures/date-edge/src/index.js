// BUG: 直接把日数塞进 Date.UTC —— 目标月没有该日时溢出到下个月（1月31日 → 3月2/3）。
const nextMonth = (date) => {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
};

module.exports = { nextMonth };
