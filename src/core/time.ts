/** 本地日期严格解析，不让无效日期自动进位后进入任务调度。 */
export function parseLocalDateTime(value: string | undefined): Date | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value ?? '');
  if (!parts) return null;
  const [y, mo, d, h, mi, se] = parts.slice(1).map(part => Number(part ?? 0));
  const date = new Date(0);
  // setFullYear 保留 00～99 年，避免 Date 构造器将其映射到 1900 年。
  date.setFullYear(y, mo - 1, d);
  date.setHours(h, mi, se, 0);
  return date.getFullYear() === y && date.getMonth() + 1 === mo && date.getDate() === d &&
    date.getHours() === h && date.getMinutes() === mi && date.getSeconds() === se ? date : null;
}
export function dateKey(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
