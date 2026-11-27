import type { TasksConfig, RunRecord, RunSummary } from './types';
import { isActive } from './types';
import { occurrence, isExpired, parseTime } from './time';
export const labels: Record<string, string> = { waiting: '等待中', queued: '排队中', running: '执行中', retrying: '等待重试', succeeded: '已完成', partial: '完成，含失败步骤', failed: '执行失败', canceled: '已取消', interrupted: '已中断', skipped: '已跳过', simulated: '演练跳过，模拟成功' };
const pad = (value: number) => String(value).padStart(2, '0');
const WEEKDAY = '日一二三四五六';
/** 秒数为零时省略秒；计划类型和下次执行时间共用同一条显示规则。 */
function formatClock(hour: number, minute: number, second: number) {
  const text = `${pad(hour)}:${pad(minute)}`;
  return second ? `${text}:${pad(second)}` : text;
}
function shortTime(time?: string) {
  const clock = parseTime(time);
  return clock ? formatClock(clock.h, clock.m, clock.s) : '';
}
/** 一次性任务保留安排的日期；停用或过期后列表仍能看出原定哪一天。 */
function shortDate(date: Date | string, now: number) {
  const value = typeof date === 'string' ? new Date(date) : date;
  const year = value.getFullYear() === new Date(now).getFullYear() ? '' : `${value.getFullYear()}年`;
  return `${year}${value.getMonth() + 1}月${value.getDate()}日`;
}
/** 列表里优先说人话：今天/明天/后天/周X，再远才落到日期。 */
function dayLabel(date: Date, now: number) {
  const base = new Date(now);
  const startOf = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((startOf(date) - startOf(base)) / 86400000);
  if (days === 0) return '今天';
  if (days === 1) return '明天';
  if (days === 2) return '后天';
  return days > 2 && days < 7 ? `周${WEEKDAY[date.getDay()]}` : shortDate(date, now);
}
function upcoming(at: number, now: number) {
  const date = new Date(at);
  return `${dayLabel(date, now)} ${formatClock(date.getHours(), date.getMinutes(), date.getSeconds())}`;
}
export function presentRun<T extends RunSummary | RunRecord>(run: T) {
  return { ...run, displayStatus: labels[run.status], displayTime: new Date(run.createdAt).toLocaleString('zh-CN'), displayMode: run.testMode ? '演练' : '实际', active: isActive(run.status) };
}
export function presentTasks(config: TasksConfig, summaries: RunSummary[], activeCount: number, runningCommands: number, storageError: string, now: number) {
  return { config, runs: summaries.map(presentRun), activeCount, runningCommands, storageError,
    plans: config.plans.map(plan => {
      const expired = isExpired(plan, now); const at = occurrence(plan, now, 'next');
      const target = (plan.targetType === 'command' ? config.commands : config.flows).find(item => item.id === plan.targetId);
      const last = summaries.find(run => run.planId === plan.id);
      return { ...plan, expired, displayTarget: target?.name, displayType: plan.type === 'daily' ? `每天 ${shortTime(plan.time)}` : plan.type === 'weekly' ? `每周 ${plan.weekdays!.map(day => WEEKDAY[day]).join('、')} ${shortTime(plan.time)}` : (plan.sameDayOnly ? '当天一次' : '仅一次') + (plan.at ? ` · ${shortDate(plan.at, now)}` : ''),
        displayMode: plan.testMode !== false ? '演练' : '实际', displayEnabled: expired ? '已过期' : plan.enabled ? '已启用' : '已停用',
        displayNext: storageError ? '运行数据不可用' : expired ? '已过期' : !plan.enabled ? '已停用' : config.paused ? '计划已暂停' : at === undefined ? '已到期／已处理' : upcoming(at, now), displayResult: last ? labels[last.status] : '',
        nextAt: at ?? 0, displayDot: last && isActive(last.status) ? 'running' : expired ? 'expired' : plan.enabled ? 'on' : 'off' };
    }) };
}
