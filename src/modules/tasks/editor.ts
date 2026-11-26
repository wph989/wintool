import type { TasksConfig } from './types';
import { validateTasks } from './validation';
import { parseLocalDateTime } from './time';

export interface EntityEdit {
  kind: 'plan' | 'command' | 'flow';
  id: string;
  values: Record<string, unknown>;
  inlineCommand?: { id: string; values: Record<string, unknown> };
  schedule?: { kind: 'daily' | 'once' | 'relative' | 'weekly' | 'today'; time?: string; date?: string; seconds?: number; weekdays?: number[] };
}
export interface EntityTarget { kind: EntityEdit['kind']; id: string }
const collections = { plan: 'plans', command: 'commands', flow: 'flows' } as const;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function validateEntityTarget(value: unknown): asserts value is EntityTarget {
  if (!object(value) || !Object.hasOwn(collections, String(value.kind)) || typeof value.id !== 'string' || !value.id.trim()) throw new Error('编辑对象类型或 ID 无效');
}
export function validateEntityEdit(value: unknown): asserts value is EntityEdit {
  validateEntityTarget(value);
  const edit = value as unknown as Record<string, unknown>;
  if (!object(edit.values) || Object.hasOwn(edit.values, 'id')) throw new Error('编辑字段须为对象，且不能修改 ID');
  if (edit.inlineCommand !== undefined && (edit.kind !== 'plan' || !object(edit.inlineCommand) || typeof edit.inlineCommand.id !== 'string' || !edit.inlineCommand.id || !object(edit.inlineCommand.values) || Object.hasOwn(edit.inlineCommand.values, 'id'))) throw new Error('任务内命令编辑数据无效');
  if (edit.schedule !== undefined && (edit.kind !== 'plan' || !object(edit.schedule) || !['daily', 'once', 'relative', 'weekly', 'today'].includes(String(edit.schedule.kind)))) throw new Error('计划时间编辑数据无效');
}

/** 未提交的字段保留，null 删除；递归合并避免图形编辑丢失扩展字段。 */
function merge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('编辑字段名称无效');
    if (value === null) delete base[key];
    else base[key] = object(value) ? merge(object(base[key]) ? base[key] : {}, value) : structuredClone(value);
  }
  return base;
}
const localText = (date: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

export function editTasks(config: TasksConfig, edit: EntityEdit, now = Date.now()): TasksConfig {
  validateEntityEdit(edit);
  const result = structuredClone(config);
  const items = result[collections[edit.kind]] as unknown as Record<string, unknown>[];
  const original = items.find(item => item.id === edit.id);
  const item = merge(original ? structuredClone(original) : { id: edit.id }, edit.values);
  if (edit.kind === 'plan') {
    const schedule = edit.schedule;
    let label = '';
    if (schedule) {
      // 相对时间以提交时的时钟转换，避免界面检查或等待保存改变实际等待时长。
      const patch: Record<string, unknown> = { type: schedule.kind === 'relative' || schedule.kind === 'today' ? 'once' : schedule.kind, at: null, time: null, weekdays: null, sameDayOnly: null };
      if (schedule.kind === 'relative') {
        if (!Number.isInteger(schedule.seconds) || schedule.seconds! < 1 || schedule.seconds! > 2147483) throw new Error('等待时间须为 1～2147483 秒');
        patch.at = localText(new Date(now + schedule.seconds! * 1000));
        label = schedule.seconds! % 3600 === 0 ? `${schedule.seconds! / 3600} 小时后` : schedule.seconds! % 60 === 0 ? `${schedule.seconds! / 60} 分钟后` : `${schedule.seconds} 秒后`;
      } else if (schedule.kind === 'once' || schedule.kind === 'today') {
        const day = schedule.kind === 'today' ? (original?.sameDayOnly ? String(original.at).slice(0, 10) : localText(new Date(now)).slice(0, 10)) : schedule.date;
        patch.at = `${day}T${schedule.time}`;
        const at = parseLocalDateTime(String(patch.at));
        if (!at) throw new Error('执行日期或时间无效');
        if (schedule.kind === 'today') {
          patch.sameDayOnly = true;
          if (item.enabled && (!original?.sameDayOnly || original.at !== patch.at) && at.getTime() <= now) throw new Error('执行时间已过，请选择今天稍后的时间。');
        }
        label = `${day} ${schedule.time}`;
      } else {
        patch.time = schedule.time;
        if (schedule.kind === 'weekly') patch.weekdays = schedule.weekdays;
        label = `${schedule.kind === 'daily' ? '每天' : '每周' + (schedule.weekdays ?? []).map(day => '日一二三四五六'[day]).join('、')} ${schedule.time}`;
      }
      merge(item, patch);
    }
    if (edit.inlineCommand) {
      const inline = edit.inlineCommand;
      const existing = result.commands.find(command => command.id === inline.id);
      const command = merge(existing ? existing as unknown as Record<string, unknown> : { id: inline.id }, inline.values);
      if (!command.name) command.name = item.name || (command.shell === 'powershell' ? 'PowerShell 命令' : '自定义命令');
      if (!existing) result.commands.push(command as unknown as TasksConfig['commands'][number]);
      item.targetType = 'command'; item.targetId = inline.id; item.inlineCommand = true;
    }
    if (!item.name) {
      const target = (item.targetType === 'flow' ? result.flows : result.commands).find(target => target.id === item.targetId);
      item.name = `${target?.name ?? '任务'} · ${label}`;
    }
  }
  if (original) items[items.indexOf(original)] = item; else items.push(item);
  validateTasks(result);
  return result;
}

export function deleteEntity(config: TasksConfig, target: EntityTarget): TasksConfig {
  validateEntityTarget(target);
  const result = structuredClone(config);
  const collection = collections[target.kind];
  (result[collection] as { id: string }[]) = result[collection].filter(item => item.id !== target.id);
  validateTasks(result);
  return result;
}
