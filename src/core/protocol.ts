/** 每次交互绑定独立请求，响应不能借用界面上随后改变的选择。 */
import { validateEntityEdit, validateEntityTarget, type EntityEdit, type EntityTarget } from '../modules/tasks/editor';
import { validateRun } from '../modules/tasks/run-state';
import type { ExecutionMode, RunRecord } from '../modules/tasks/types';
interface Request { requestId: string }
export type RunMode = ExecutionMode;
export type WindowAction = Request & (
  | { action: 'saveEntity' | 'validateEntity'; edit: EntityEdit; revision: number }
  | { action: 'deleteEntity'; edit: EntityTarget; revision: number }
  | { action: 'saveJson'; configText: string; revision: number }
  | { action: 'validateJson' | 'formatJson'; configText: string }
  | { action: 'setPlanEnabled'; planId: string; enabled: boolean; revision: number }
  | { action: 'testRun' | 'runNow' | 'previewRun'; planId: string; revision: number }
  // 草稿运行携带完整编辑内容：不保存也有明确快照，确认后原样重发。
  | { action: 'previewDraft' | 'runDraft'; edit: EntityEdit; mode: RunMode; revision: number }
  | { action: 'previewDirect'; targetType: 'command' | 'flow'; targetId: string; mode: RunMode; revision: number }
  | { action: 'runDirect'; targetType: 'command' | 'flow'; targetId: string; mode: RunMode; revision: number }
  | { action: 'cancelRun' | 'getRun'; runId: string }
  | { action: 'togglePause' | 'abortShutdown' | 'openConfig' | 'openData' | 'openLogs' | 'quit' }
);
export type WindowResult = string | { message: string; data: unknown };
type ActionName = WindowAction['action'];
export type WindowResponse = Request & { type: 'result'; message: string } & (
  | { success: false; action: ActionName }
  | { success: true; action: 'previewRun'; data: { planId: string; revision: number } }
  | { success: true; action: 'previewDraft' | 'previewDirect'; data: { token: string; revision: number } }
  | { success: true; action: 'getRun'; data: RunRecord & { version: number } }
  | { success: true; action: 'formatJson'; data: string }
  | { success: true; action: Exclude<ActionName, 'previewRun' | 'previewDraft' | 'previewDirect' | 'getRun' | 'formatJson'> }
);

/** 后端同样核对返回载荷，避免错误关联的数据跨过窗口边界。 */
export function successResponse(request: WindowAction, result: WindowResult): WindowResponse {
  const base = { type: 'result' as const, requestId: request.requestId, success: true as const, message: typeof result === 'string' ? result : result.message };
  const data = typeof result === 'string' ? undefined : result.data;
  switch (request.action) {
    case 'previewRun': {
      const binding = data as { planId?: unknown; revision?: unknown } | undefined;
      if (binding?.planId !== request.planId || binding?.revision !== request.revision) throw new Error('预览响应目标或版本与请求不匹配');
      return { ...base, action: request.action, data: { planId: request.planId, revision: request.revision } };
    }
    case 'previewDraft': {
      const binding = data as { token?: unknown; revision?: unknown } | undefined;
      if (binding?.token !== request.edit.id || binding?.revision !== request.revision) throw new Error('预览响应目标或版本与请求不匹配');
      return { ...base, action: request.action, data: { token: request.edit.id, revision: request.revision } };
    }
    case 'previewDirect': {
      const token = `${request.targetType}:${request.targetId}`;
      const binding = data as { token?: unknown; revision?: unknown } | undefined;
      if (binding?.token !== token || binding?.revision !== request.revision) throw new Error('预览响应目标或版本与请求不匹配');
      return { ...base, action: request.action, data: { token, revision: request.revision } };
    }
    case 'getRun': {
      validateRun(data);
      if (data.id !== request.runId || !Number.isSafeInteger(data.version) || data.version! < 1) throw new Error('运行详情响应目标或版本无效');
      return { ...base, action: request.action, data: data as RunRecord & { version: number } };
    }
    case 'formatJson':
      if (typeof data !== 'string') throw new Error('格式化响应须为配置文本');
      return { ...base, action: request.action, data };
    default: return { ...base, action: request.action };
  }
}

const mode = (value: unknown): value is RunMode => value === 'actual' || value === 'drill';

export function parseWindowAction(value: unknown): WindowAction {
  if (!value || typeof value !== 'object') throw new Error('窗口操作须为对象');
  const item = value as Record<string, unknown>;
  if (typeof item.requestId !== 'string' || !item.requestId || item.requestId.length > 128) throw new Error('窗口请求缺少有效标识');
  const actions = ['saveEntity', 'deleteEntity', 'validateEntity', 'saveJson', 'validateJson', 'formatJson', 'testRun', 'runNow', 'previewRun', 'previewDraft', 'runDraft', 'previewDirect', 'runDirect', 'setPlanEnabled', 'cancelRun', 'getRun', 'togglePause', 'abortShutdown', 'openConfig', 'openData', 'openLogs', 'quit'];
  if (!actions.includes(String(item.action))) throw new Error('未知的窗口操作');
  if (['saveEntity', 'deleteEntity', 'validateEntity', 'saveJson', 'testRun', 'runNow', 'previewRun', 'previewDraft', 'runDraft', 'previewDirect', 'runDirect', 'setPlanEnabled'].includes(String(item.action)) &&
      (!Number.isSafeInteger(item.revision) || Number(item.revision) < 0)) throw new Error('窗口请求缺少配置版本');
  const idKey = ['testRun', 'runNow', 'previewRun', 'setPlanEnabled'].includes(String(item.action)) ? 'planId'
    : ['cancelRun', 'getRun'].includes(String(item.action)) ? 'runId' : undefined;
  if (idKey && (typeof item[idKey] !== 'string' || !item[idKey])) throw new Error('窗口请求缺少目标标识');
  if (item.action === 'setPlanEnabled' && typeof item.enabled !== 'boolean') throw new Error('启用状态须为布尔值');
  if (['saveJson', 'validateJson', 'formatJson'].includes(String(item.action)) && typeof item.configText !== 'string') throw new Error('配置文本须为字符串');
  if (item.action === 'saveEntity' || item.action === 'validateEntity') validateEntityEdit(item.edit);
  if (item.action === 'deleteEntity') validateEntityTarget(item.edit);
  if (item.action === 'previewDraft' || item.action === 'runDraft') {
    validateEntityEdit(item.edit);
    if (item.edit.kind !== 'plan') throw new Error('只能执行任务草稿');
    if (!mode(item.mode)) throw new Error('执行方式须为实际执行或演练');
  }
  if (item.action === 'previewDirect' || item.action === 'runDirect') {
    if (item.targetType !== 'command' && item.targetType !== 'flow') throw new Error('直接执行目标须为命令或流程');
    if (typeof item.targetId !== 'string' || !item.targetId) throw new Error('窗口请求缺少目标标识');
    if (!mode(item.mode)) throw new Error('执行方式须为实际执行或演练');
  }
  return item as unknown as WindowAction;
}
