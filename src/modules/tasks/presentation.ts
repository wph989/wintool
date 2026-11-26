import type { TasksConfig, RunRecord, RunSummary } from './types';
import { isActive } from './types';
import { occurrence, isExpired } from './time';
export const labels: Record<string, string> = { waiting: '等待中', queued: '排队中', running: '执行中', retrying: '等待重试', succeeded: '已完成', partial: '完成，含失败步骤', failed: '执行失败', canceled: '已取消', interrupted: '已中断', skipped: '已跳过', simulated: '演练跳过，模拟成功' };
export function presentRun<T extends RunSummary | RunRecord>(run: T) {
  return { ...run, displayStatus: labels[run.status], displayTime: new Date(run.createdAt).toLocaleString('zh-CN'), displayMode: run.testMode ? '演练' : '实际', active: isActive(run.status) };
}
export function presentTasks(config: TasksConfig, summaries: RunSummary[], activeCount: number, runningCommands: number, storageError: string, now: number) {
  return { config, runs: summaries.map(presentRun), activeCount, runningCommands, storageError,
    plans: config.plans.map(plan => {
      const expired = isExpired(plan, now); const at = occurrence(plan, now, 'next');
      const target = (plan.targetType === 'command' ? config.commands : config.flows).find(item => item.id === plan.targetId);
      const last = summaries.find(run => run.planId === plan.id);
      return { ...plan, displayTarget: target?.name, displayType: plan.type === 'daily' ? `每天 ${plan.time}` : plan.type === 'weekly' ? `每周 ${plan.weekdays!.map(day => '日一二三四五六'[day]).join('、')} ${plan.time}` : (plan.sameDayOnly ? '当天一次 · ' : '') + plan.at?.replace('T', ' '),
        displayMode: plan.testMode !== false ? '演练' : '实际', displayEnabled: expired ? '已过期' : plan.enabled ? '已启用' : '已停用',
        displayNext: storageError ? '运行数据不可用' : expired ? '已过期' : !plan.enabled ? '已停用' : config.paused ? '计划已暂停' : at === undefined ? '已到期／已处理' : new Date(at).toLocaleString('zh-CN'), displayResult: last ? labels[last.status] : '—',
        nextAt: at ?? 0, displayDot: last && isActive(last.status) ? 'running' : expired ? 'expired' : plan.enabled ? 'on' : 'off' };
    }) };
}
