// BUG: 比较器两维都反了，且原地排序修改了入参
function sortRecords(records) {
  return [...records].sort((a, b) => a.age - b.age || b.name.localeCompare(a.name));
}

module.exports = { sortRecords };
