import type { Plan } from './types';
import { dateKey } from '../../core/time';
export { parseLocalDateTime, dateKey } from '../../core/time';
export function isExpired(plan: Plan, now: number): boolean {
  // 以保存的日期作为有效期，重启或恢复计划时不能把昨天的任务重新绑定到今天。
  return plan.type === 'once' && plan.sameDayOnly === true && dateKey(new Date(plan.at!)) < dateKey(new Date(now));
}
export function parseTime(text: unknown): { h: number; m: number; s: number } | null {
  if (typeof text !== 'string') return null;
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (!match) return null;
  const [h, m, s] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return h <= 23 && m <= 59 && s <= 59 ? { h, m, s } : null;
}
export function occurrence(plan: Plan, now: number, direction: 'previous' | 'next'): number | undefined {
  if (plan.type === 'once') {
    if (isExpired(plan, now)) return undefined;
    const at = new Date(plan.at!).getTime();
    return Number.isFinite(at) && (direction === 'previous' ? at <= now : at > now) ? at : undefined;
  }
  const clock = parseTime(plan.time);
  if (!clock) return undefined;
  // 按本地日历加减天数，跨夏令时不以固定 24 小时推算日期。
  for (let offset = 0; offset <= 7; offset++) {
    const at = new Date(now);
    at.setDate(at.getDate() + (direction === 'previous' ? -offset : offset));
    at.setHours(clock.h, clock.m, clock.s, 0);
    if (plan.type === 'weekly' && !plan.weekdays?.includes(at.getDay())) continue;
    if (direction === 'previous' ? at.getTime() <= now : at.getTime() > now) return at.getTime();
  }
  return undefined;
}
