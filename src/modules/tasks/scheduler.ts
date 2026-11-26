import type { Plan, TasksConfig } from './types';
import { occurrence } from './time';
export interface DuePlan { plan: Plan; at: number; skip: boolean }
const scheduleKey = (plan: Plan): string => JSON.stringify([plan.type, plan.time, plan.at, plan.weekdays, plan.sameDayOnly]);
/** 只观察触发时间，持久化和运行副作用由协调入口负责。 */
export class ScheduleObserver {
  private lastTick?: number;
  private wasPaused = false;
  private resumed = new Set<string>();
  apply(previous: TasksConfig, next: TasksConfig): void {
    const old = new Map(previous.plans.map(plan => [plan.id, plan]));
    for (const plan of next.plans) {
      const before = old.get(plan.id);
      if (previous.paused && !next.paused || before && ((!before.enabled && plan.enabled) || scheduleKey(before) !== scheduleKey(plan))) this.resumed.add(plan.id);
    }
    const ids = new Set(next.plans.map(plan => plan.id));
    for (const id of this.resumed) if (!ids.has(id)) this.resumed.delete(id);
  }
  observe(config: TasksConfig, cursors: Record<string, number>, pending: ReadonlySet<string>, now: number): DuePlan[] {
    const gap = this.lastTick === undefined || now - this.lastTick > 2500 || now < this.lastTick || this.wasPaused;
    this.lastTick = now; this.wasPaused = !!config.paused;
    if (config.paused) return [];
    const due: DuePlan[] = [];
    for (const plan of config.plans) {
      if (!plan.enabled) continue;
      const resumed = this.resumed.delete(plan.id);
      const at = occurrence(plan, now, 'previous');
      const watermark = Object.hasOwn(cursors, plan.id) ? cursors[plan.id] : undefined;
      if (at === undefined || at <= (watermark ?? -1) || pending.has(`${plan.id}:${at}`)) continue;
      const missed = (gap || resumed || watermark === undefined) && now - at > 1000;
      due.push({ plan, at, skip: missed && plan.missed !== 'once' });
    }
    return due;
  }
}
