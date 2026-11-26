/** 每次交互绑定独立请求，响应不能借用界面上随后改变的选择。 */
import { validateEntityEdit, validateEntityTarget, type EntityEdit, type EntityTarget } from '../modules/tasks/editor';
import { validateRun } from '../modules/tasks/run-state';
import type { RunRecord } from '../modules/tasks/types';
interface Request { requestId: string }
export type WindowAction = Request & (
  | { action: 'saveEntity' | 'validateEntity'; edit: EntityEdit; revision: number }
  | { action: 'deleteEntity'; edit: EntityTarget; revision: number }
  | { action: 'saveJson'; configText: string; revision: number }
  | { action: 'validateJson' | 'formatJson'; configText: string }
  | { action: 'testRun' | 'runNow' | 'previewRun'; planId: string; revision: number }
  | { action: 'cancelRun' | 'getRun'; runId: string }
  | { action: 'togglePause' | 'abortShutdown' | 'openConfig' | 'openData' | 'openLogs' | 'quit' }
);
export type WindowResult = string | { message: string; data: unknown };
type ActionName = WindowAction['action'];
export type WindowResponse = Request & { type: 'result'; message: string } & (
  | { success: false; action: ActionName }
  | { success: true; action: 'previewRun'; data: { planId: string; revision: number } }
  | { success: true; action: 'getRun'; data: RunRecord & { version: number } }
  | { success: true; action: 'formatJson'; data: string }
  | { success: true; action: Exclude<ActionName, 'previewRun' | 'getRun' | 'formatJson'> }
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

export function parseWindowAction(value: unknown): WindowAction {
  if (!value || typeof value !== 'object') throw new Error('窗口操作须为对象');
  const item = value as Record<string, unknown>;
  if (typeof item.requestId !== 'string' || !item.requestId || item.requestId.length > 128) throw new Error('窗口请求缺少有效标识');
  const actions = ['saveEntity', 'deleteEntity', 'validateEntity', 'saveJson', 'validateJson', 'formatJson', 'testRun', 'runNow', 'previewRun', 'cancelRun', 'getRun', 'togglePause', 'abortShutdown', 'openConfig', 'openData', 'openLogs', 'quit'];
  if (!actions.includes(String(item.action))) throw new Error('未知的窗口操作');
  if (['saveEntity', 'deleteEntity', 'validateEntity', 'saveJson', 'testRun', 'runNow', 'previewRun'].includes(String(item.action)) &&
      (!Number.isSafeInteger(item.revision) || Number(item.revision) < 0)) throw new Error('窗口请求缺少配置版本');
  const idKey = ['testRun', 'runNow', 'previewRun'].includes(String(item.action)) ? 'planId'
    : ['cancelRun', 'getRun'].includes(String(item.action)) ? 'runId' : undefined;
  if (idKey && (typeof item[idKey] !== 'string' || !item[idKey])) throw new Error('窗口请求缺少目标标识');
  if (['saveJson', 'validateJson', 'formatJson'].includes(String(item.action)) && typeof item.configText !== 'string') throw new Error('配置文本须为字符串');
  if (item.action === 'saveEntity' || item.action === 'validateEntity') validateEntityEdit(item.edit);
  if (item.action === 'deleteEntity') validateEntityTarget(item.edit);
  return item as unknown as WindowAction;
}
