import { setTimeout as delay } from 'node:timers/promises';
export interface Clock {
  wall(): number;
  monotonic(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}
export const systemClock: Clock = { wall: Date.now, monotonic: () => performance.now(), sleep: (ms, signal) => delay(ms, undefined, { signal }) };
export async function waitAbsolute(clock: Clock, until: number, signal: AbortSignal): Promise<void> {
  // 每次唤醒重读墙上时间，回拨后不能在设定的最早时刻之前执行。
  while (clock.wall() < until) { signal.throwIfAborted(); await clock.sleep(Math.min(500, until - clock.wall()), signal); }
  signal.throwIfAborted();
}
export async function waitDuration(clock: Clock, milliseconds: number, signal: AbortSignal): Promise<void> {
  const end = clock.monotonic() + milliseconds;
  while (clock.monotonic() < end) { signal.throwIfAborted(); await clock.sleep(Math.max(1, end - clock.monotonic()), signal); }
  signal.throwIfAborted();
}
