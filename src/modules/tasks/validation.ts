import type { TasksConfig, Step } from './types';
import { parseTime, parseLocalDateTime } from './time';

/** 所有入口校验引用及执行选项，删除被引用对象时也会在这里阻止保存。 */
export function validateTasks(value: unknown): void {
  const fail = (message: string): never => { throw new Error(message); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('定时任务配置须为对象');
  const cfg = value as TasksConfig;
  const ids = (items: unknown, label: string): Set<string> => {
    if (!Array.isArray(items)) fail(`${label}须为数组`);
    const found = new Set<string>();
    for (const item of items as { id: string; name: string }[]) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id.trim() || found.has(item.id)) fail(`${label} ID 为空或重复`);
      if (typeof item.name !== 'string' || !item.name.trim()) fail(`${label}名称不能为空`);
      found.add(item.id);
    }
    return found;
  };
  const commandIds = ids(cfg.commands, '命令');
  const flowIds = ids(cfg.flows, '流程');
  ids(cfg.plans, '计划');
  const number = (value: unknown, label: string, min = 0, max = 2147483): void => {
    if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)) fail(`${label}须为 ${min}～${max} 的整数`);
  };
  const boolean = (value: unknown, label: string): void => { if (value !== undefined && typeof value !== 'boolean') fail(`${label}须为 true 或 false`); };
  const step = (item: Step): void => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('流程步骤须为对象');
    number(item.delaySec, '步骤间隔'); number(item.timeoutSec, '命令超时');
    number(item.maxRetries, '最大重试次数', 0, 100); number(item.retryIntervalSec, '重试间隔', 1);
    if (item.onFailure !== undefined && !['stop', 'continue'].includes(item.onFailure)) fail('最终失败处理须为 stop 或 continue');
  };
  const start = (value: unknown): void => { if (value !== undefined && !parseTime(value)) fail('首条命令开始时间须为有效的 HH:mm:ss'); };
  boolean(cfg.paused, '暂停计划'); number(cfg.maxConcurrent, '同时执行命令数', 1, 16);
  for (const command of cfg.commands) {
    if (!['cmd', 'powershell'].includes(command.shell)) fail('执行环境须为 CMD 或 PowerShell');
    if (typeof command.script !== 'string' || !command.script.trim()) fail(`「${command.name}」的命令内容不能为空`);
    // 与输出预算一致，避免单条命令长期占用过多内存或被误当作数据文件。
    if (command.script.length > 1024 * 1024) fail(`「${command.name}」的命令内容过长（最多 1 MiB）`);
    if (command.cwd !== undefined && typeof command.cwd !== 'string') fail('工作目录须为文本');
    boolean(command.skipOnTest, '演练时跳过');
    if (command.successExitCodes !== undefined && (!Array.isArray(command.successExitCodes) || !command.successExitCodes.length || command.successExitCodes.length > 256 || command.successExitCodes.some(code => !Number.isInteger(code) || code < 0 || code > 2147483647))) fail('成功退出码须为非空整数数组，最多 256 项');
  }
  for (const flow of cfg.flows) {
    start(flow.startTime);
    if (!Array.isArray(flow.steps) || !flow.steps.length) fail(`「${flow.name}」至少需要一个步骤`);
    for (const item of flow.steps) { step(item); if (!commandIds.has(item.commandId)) fail(`「${flow.name}」引用的命令不存在，请先解除引用`); }
  }
  for (const plan of cfg.plans) {
    if (!['command', 'flow'].includes(plan.targetType) || !(plan.targetType === 'command' ? commandIds : flowIds).has(plan.targetId)) fail(`「${plan.name}」的执行目标不存在，请先解除引用`);
    if (plan.type === 'once') { if (!parseLocalDateTime(plan.at)) fail(`「${plan.name}」的日期或时间无效`); }
    else if (plan.type === 'daily' || plan.type === 'weekly') { if (!parseTime(plan.time)) fail('执行时间须为有效的 HH:mm:ss'); }
    else fail('计划类型须为 daily、once 或 weekly');
    if (plan.type === 'weekly' && (!Array.isArray(plan.weekdays) || !plan.weekdays.length || plan.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6))) fail('每周计划至少选择一天');
    if (typeof plan.enabled !== 'boolean') fail('计划启用状态须为 true 或 false');
    boolean(plan.testMode, '演练模式'); boolean(plan.inlineCommand, '就地编辑命令');
    if (plan.inlineCommand && plan.targetType !== 'command') fail('就地编辑命令仅适用于单条命令任务');
    boolean(plan.sameDayOnly, '仅当天有效');
    if (plan.sameDayOnly && plan.type !== 'once') fail('仅当天有效只适用于一次性任务');
    start(plan.startTime); if (plan.step !== undefined) step(plan.step as Step);
    if (plan.missed !== undefined && !['skip', 'once'].includes(plan.missed)) fail('错过计划处理须为 skip 或 once');
  }
}
