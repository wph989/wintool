import { isActive, type RunRecord, type RunStatus } from './types';
import { validateTasks } from './validation';

const statuses = new Set(['waiting', 'queued', 'running', 'retrying', 'succeeded', 'partial', 'failed', 'canceled', 'interrupted', 'skipped']);

/** 数据来自磁盘时仍须验证嵌套结构，类型断言不能替代运行时边界。 */
export function validateRun(value: unknown): asserts value is RunRecord {
  const fail = (): never => { throw new Error('运行记录结构无效'); };
  if (!value || typeof value !== 'object') fail();
  const run = value as RunRecord;
  for (const key of ['id', 'name', 'targetKey'] as const) if (typeof run[key] !== 'string' || !run[key]) fail();
  if (run.planId !== undefined && typeof run.planId !== 'string') fail();
  if (!statuses.has(run.status) || typeof run.testMode !== 'boolean' || !Array.isArray(run.steps)) fail();
  const time = (number: unknown, required = false): void => {
    if (number === undefined && !required) return;
    if (!Number.isSafeInteger(number) || Number(number) < 0) fail();
  };
  time(run.createdAt, true); time(run.plannedAt, true); time(run.startedAt); time(run.endedAt); time(run.waitUntil);
  for (const step of run.steps) {
    if (!step || !step.command || !step.settings || !Array.isArray(step.attempts) ||
        (!statuses.has(step.status) && step.status !== 'simulated')) fail();
    validateTasks({ commands: [step.command], flows: [{ id: 'check', name: '校验', steps: [step.settings] }], plans: [] });
    time(step.startedAt); time(step.endedAt);
    for (const attempt of step.attempts) {
      if (!attempt || typeof attempt !== 'object') fail();
      time(attempt.startedAt, true); time(attempt.endedAt);
      if (attempt.exitCode !== undefined && attempt.exitCode !== null && !Number.isInteger(attempt.exitCode)) fail();
      if (attempt.timedOut !== undefined && typeof attempt.timedOut !== 'boolean') fail();
      if (attempt.outputTail !== undefined && typeof attempt.outputTail !== 'string') fail();
      if (attempt.error !== undefined && typeof attempt.error !== 'string') fail();
    }
  }
}

export function finishRun(run: RunRecord, status: Extract<RunStatus, 'succeeded' | 'partial' | 'failed' | 'canceled' | 'interrupted' | 'skipped'>, now: number, message?: string): void {
  run.status = status; run.endedAt = now; delete run.waitUntil;
  if (message) run.message = message;
  // 终态下不能残留运行中的步骤或未闭合尝试；未开始步骤与已开始步骤分别收尾。
  for (const step of run.steps) {
    if (isActive(step.status as RunStatus)) {
      step.status = step.startedAt === undefined ? 'skipped' : status === 'failed' ? 'failed'
        : status === 'canceled' || status === 'interrupted' ? status : 'skipped';
      step.endedAt = now;
    }
    for (const attempt of step.attempts) if (attempt.endedAt === undefined) {
      attempt.endedAt = now;
      attempt.error ??= message ?? '运行结束前未取得命令结果';
    }
  }
}
