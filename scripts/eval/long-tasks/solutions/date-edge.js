// nextMonth：月 +1，日溢出截断到目标月最后一天；UTC 语义；不改入参。
const daysInMonthUtc = (year, monthIndex) =>
  new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

const nextMonth = (date) => {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const targetYear = month === 11 ? year + 1 : year;
  const targetMonth = (month + 1) % 12;
  const day = Math.min(date.getUTCDate(), daysInMonthUtc(targetYear, targetMonth));
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      day,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
};

module.exports = { nextMonth };
