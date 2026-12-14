/** 严格五字段 cron 表达式：单次解析、缓存复用、时区匹配。 */
export class CronExpression {
  private static readonly CACHE_LIMIT = 512;
  private static readonly ZONE_CACHE_LIMIT = 64;
  private static readonly cache = new Map<string, CronExpression | null>();
  private static readonly formatters = new Map<string, Intl.DateTimeFormat>();
  private static readonly WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

  private readonly minute: ReadonlySet<number>;
  private readonly hour: ReadonlySet<number>;
  private readonly dayOfMonth: ReadonlySet<number>;
  private readonly month: ReadonlySet<number>;
  private readonly dayOfWeek: ReadonlySet<number>;
  private readonly dayOfMonthWildcard: boolean;
  private readonly dayOfWeekWildcard: boolean;

  private constructor(
    minute: ReadonlySet<number>,
    hour: ReadonlySet<number>,
    dayOfMonth: ReadonlySet<number>,
    month: ReadonlySet<number>,
    dayOfWeek: ReadonlySet<number>,
    dayOfMonthWildcard: boolean,
    dayOfWeekWildcard: boolean,
  ) {
    this.minute = minute;
    this.hour = hour;
    this.dayOfMonth = dayOfMonth;
    this.month = month;
    this.dayOfWeek = dayOfWeek;
    this.dayOfMonthWildcard = dayOfMonthWildcard;
    this.dayOfWeekWildcard = dayOfWeekWildcard;
  }

  /**
   * 解析标准五字段 cron。
   * @param expression 原始表达式。
   * @returns 解析结果；非法表达式为 undefined。
   */
  public static parse(expression: string): CronExpression | undefined {
    const normalized = expression.trim();
    if (CronExpression.cache.has(normalized)) return CronExpression.cache.get(normalized) ?? undefined;
    const fields = normalized.split(/\s+/u);
    const minute = fields.length === 5 ? CronExpression.expandField(fields[0]!, 0, 59) : undefined;
    const hour = fields.length === 5 ? CronExpression.expandField(fields[1]!, 0, 23) : undefined;
    const dayOfMonth = fields.length === 5 ? CronExpression.expandField(fields[2]!, 1, 31) : undefined;
    const month = fields.length === 5 ? CronExpression.expandField(fields[3]!, 1, 12) : undefined;
    const dayOfWeek = fields.length === 5 ? CronExpression.expandField(fields[4]!, 0, 7) : undefined;
    if (
      minute === undefined ||
      hour === undefined ||
      dayOfMonth === undefined ||
      month === undefined ||
      dayOfWeek === undefined
    ) {
      CronExpression.remember(normalized, null);
      return undefined;
    }
    if (dayOfWeek.delete(7)) dayOfWeek.add(0);
    const parsed = new CronExpression(
      minute,
      hour,
      dayOfMonth,
      month,
      dayOfWeek,
      CronExpression.isWildcard(fields[2]!),
      CronExpression.isWildcard(fields[4]!),
    );
    CronExpression.remember(normalized, parsed);
    return parsed;
  }

  /**
   * 判断表达式是否命中指定时刻。
   * @param date 待判断时间。
   * @param timezone IANA 时区。
   * @returns 命中为 true；非法时区或字段为 false。
   */
  public matches(date: Date, timezone: string): boolean {
    const formatter = CronExpression.formatterFor(timezone);
    if (formatter === undefined) return false;
    try {
      const values = new Map(formatter.formatToParts(date).map((part) => [part.type, part.value]));
      const minute = Number(values.get('minute'));
      const hour = Number(values.get('hour'));
      const day = Number(values.get('day'));
      const month = Number(values.get('month'));
      const weekday = CronExpression.WEEKDAYS.indexOf(
        values.get('weekday') as (typeof CronExpression.WEEKDAYS)[number],
      );
      if (!this.minute.has(minute) || !this.hour.has(hour) || !this.month.has(month)) return false;
      const dayOfMonthHit = this.dayOfMonth.has(day);
      const dayOfWeekHit = this.dayOfWeek.has(weekday);
      if (this.dayOfMonthWildcard && this.dayOfWeekWildcard) return true;
      if (this.dayOfMonthWildcard) return dayOfWeekHit;
      if (this.dayOfWeekWildcard) return dayOfMonthHit;
      return dayOfMonthHit || dayOfWeekHit;
    } catch {
      return false;
    }
  }

  /**
   * 严格展开单个 cron 字段。
   * @param field 字段文本。
   * @param min 最小值。
   * @param max 最大值。
   * @returns 值集合；任一语法错误时为 undefined。
   */
  public static expandField(field: string, min: number, max: number): Set<number> | undefined {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) return undefined;
    const out = new Set<number>();
    for (const part of field.split(',')) {
      if (part === '') return undefined;
      const firstSlash = part.indexOf('/');
      if (firstSlash >= 0 && part.indexOf('/', firstSlash + 1) >= 0) return undefined;
      const base = firstSlash < 0 ? part : part.slice(0, firstSlash);
      const stepText = firstSlash < 0 ? undefined : part.slice(firstSlash + 1);
      const step = stepText === undefined ? 1 : Number(stepText);
      if (!Number.isInteger(step) || step < 1) return undefined;
      let low: number;
      let high: number;
      if (base === '*') {
        low = min;
        high = max;
      } else {
        const dash = base.indexOf('-');
        if (dash >= 0 && base.indexOf('-', dash + 1) >= 0) return undefined;
        if (dash >= 0) {
          const lowText = base.slice(0, dash);
          const highText = base.slice(dash + 1);
          if (!/^\d+$/u.test(lowText) || !/^\d+$/u.test(highText)) return undefined;
          low = Number(lowText);
          high = Number(highText);
        } else {
          if (!/^\d+$/u.test(base)) return undefined;
          low = Number(base);
          high = stepText === undefined ? low : max;
        }
      }
      if (!Number.isInteger(low) || !Number.isInteger(high) || low < min || high > max || low > high) {
        return undefined;
      }
      for (let value = low; value <= high; value += step) out.add(value);
    }
    return out;
  }

  /**
   * 字段是否为通配：字面星号，或以星号起始、步长为 1 的步进写法（含前导零）。
   * 二者展开集合相同，必须同走通配分支，否则 DOM/DOW 的 OR 判定会放大命中窗口。
   */
  private static isWildcard(field: string): boolean {
    if (field === '*') return true;
    const slash = field.indexOf('/');
    if (slash < 0 || field.slice(0, slash) !== '*') return false;
    const stepText = field.slice(slash + 1);
    return /^\d+$/u.test(stepText) && Number(stepText) === 1;
  }

  /** 写入有界缓存。 */
  private static remember(expression: string, parsed: CronExpression | null): void {
    if (CronExpression.cache.size >= CronExpression.CACHE_LIMIT) {
      for (const oldest of CronExpression.cache.keys()) {
        CronExpression.cache.delete(oldest);
        break;
      }
    }
    CronExpression.cache.set(expression, parsed);
  }

  /** 获取有界时区 formatter 缓存。 */
  private static formatterFor(timezone: string): Intl.DateTimeFormat | undefined {
    if (CronExpression.formatters.has(timezone)) return CronExpression.formatters.get(timezone);
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hourCycle: 'h23',
        minute: '2-digit',
        hour: '2-digit',
        day: '2-digit',
        month: '2-digit',
        weekday: 'short',
      });
      if (CronExpression.formatters.size >= CronExpression.ZONE_CACHE_LIMIT) {
        for (const oldest of CronExpression.formatters.keys()) {
          CronExpression.formatters.delete(oldest);
          break;
        }
      }
      CronExpression.formatters.set(timezone, formatter);
      return formatter;
    } catch {
      return undefined;
    }
  }
}
