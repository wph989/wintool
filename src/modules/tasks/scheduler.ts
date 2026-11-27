import type { Plan, TasksConfig } from './types';
import { occurrence } from './time';
export interface DuePlan { plan: Plan; at: number; skip: boolean }
const scheduleKey = (plan: Plan): string => JSON.stringify([plan.type, plan.time, plan.at, plan.weekdays, plan.sameDayOnly]);
/** 只观察触发时间，持久化和运行副作用由协调入口负责。 */
export class ScheduleObserver {
  private lastTick?: number;
  private lastMonotonic?: number;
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
  observe(config: TasksConfig, cursors: Record<string, number>, pending: ReadonlySet<string>, now: number, monotonic?: number): DuePlan[] {
    const wallGap = this.lastTick === undefined ? 0 : now - this.lastTick;
    const monoGap = monotonic !== undefined && this.lastMonotonic !== undefined ? monotonic - this.lastMonotonic : wallGap;
    // 醒睡/休眠时墙上时钟跳变而单调时钟可能仍前进；普通事件循环卡顿则两者同步前进。
    const slept = this.lastTick !== undefined && monotonic !== undefined && this.lastMonotonic !== undefined && wallGap > 2500 && monoGap < wallGap / 2;
    const stall = this.lastTick !== undefined && monoGap > 2500 && !slept;
    const gap = this.lastTick === undefined || wallGap > 2500 || wallGap < 0 || this.wasPaused || slept;
    this.lastTick = now; this.lastMonotonic = monotonic; this.wasPaused = !!config.paused;
    if (config.paused) return [];
    const due: DuePlan[] = [];
    for (const plan of config.plans) {
      if (!plan.enabled) continue;
      const resumed = this.resumed.delete(plan.id);
      const at = occurrence(plan, now, 'previous');
      const watermark = Object.hasOwn(cursors, plan.id) ? cursors[plan.id] : undefined;
      if (at === undefined || at <= (watermark ?? -1) || pending.has(`${plan.id}:${at}`)) continue;
      // 短暂事件循环卡顿允许迟一点执行；真正的休眠和重启仍按错过策略处理。
      const missed = (gap || resumed || watermark === undefined) && now - at > (stall ? 30_000 : 1000);
      due.push({ plan, at, skip: missed && plan.missed !== 'once' });
    }
    return due;
  }
}
