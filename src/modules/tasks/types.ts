export interface Command {
  id: string;
  name: string;
  shell: 'cmd' | 'powershell';
  script: string;
  cwd?: string;
  successExitCodes?: number[];
  skipOnTest?: boolean;
}
export interface Step {
  commandId: string;
  delaySec?: number;
  timeoutSec?: number;
  maxRetries?: number;
  retryIntervalSec?: number;
  onFailure?: 'stop' | 'continue';
}
export interface Flow { id: string; name: string; startTime?: string; steps: Step[] }
export interface Plan {
  id: string;
  name: string;
  targetType: 'command' | 'flow';
  targetId: string;
  /** 在任务页就地编辑所引用的命令，执行仍使用统一命令库。 */
  inlineCommand?: boolean;
  type: 'daily' | 'once' | 'weekly';
  time?: string;
  at?: string;
  /** 仅在 at 所属的本地日期内有效，跨日后不得补执行。 */
  sameDayOnly?: boolean;
  weekdays?: number[];
  enabled: boolean;
  testMode?: boolean;
  missed?: 'skip' | 'once';
  startTime?: string;
  step?: Omit<Step, 'commandId'>;
}
export interface TasksConfig { commands: Command[]; flows: Flow[]; plans: Plan[]; paused?: boolean; maxConcurrent?: number }
export type RunStatus = 'waiting' | 'queued' | 'running' | 'retrying' | 'succeeded' | 'partial' | 'failed' | 'canceled' | 'interrupted' | 'skipped';
/** 实际执行与演练；演练跳过标记 skipOnTest 的命令并记录模拟成功。 */
export type ExecutionMode = 'actual' | 'drill';
export interface Attempt { startedAt: number; endedAt?: number; exitCode?: number | null; timedOut?: boolean; outputTail?: string; outputPruned?: boolean; error?: string }
export interface StepRun {
  command: Command;
  settings: Step;
  status: RunStatus | 'simulated';
  startedAt?: number;
  endedAt?: number;
  attempts: Attempt[];
}
export interface RunRecord {
  id: string;
  planId?: string;
  name: string;
  targetKey: string;
  plannedAt: number;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  startTime?: string;
  testMode: boolean;
  status: RunStatus;
  message?: string;
  waitUntil?: number;
  steps: StepRun[];
  version?: number;
}
export type RunSummary = Omit<RunRecord, 'steps'> & { version: number };
export const isActive = (status: RunStatus): boolean => ['waiting', 'queued', 'running', 'retrying'].includes(status);
export function createDefaultTasksConfig(): TasksConfig {
  return { paused: false, maxConcurrent: 2, commands: [
    { id: 'example', name: '输出当前时间', shell: 'powershell', script: 'Get-Date', successExitCodes: [0], skipOnTest: false },
    { id: 'shutdown', name: '关机（60 秒倒计时）', shell: 'cmd', script: 'shutdown /s /t 60', skipOnTest: true },
    { id: 'restart', name: '重启（60 秒倒计时）', shell: 'cmd', script: 'shutdown /r /t 60', skipOnTest: true },
  ], flows: [], plans: [] };
}
