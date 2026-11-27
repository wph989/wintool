import { launchDetached } from './core/process';
import { ensureDirs, paths } from './core/paths';
import { Logger } from './core/logger';
import { ConfigStore } from './core/config';
import { Notifier } from './core/notify';
import { Tray } from './core/tray';
import { DesktopWindow } from './core/window';
import { registerModule, listModules, initAll, startAll, disposeAll } from './core/registry';
import type { ModuleContext } from './core/module';
import { TasksModule } from './modules/tasks';
import { validateTasks } from './modules/tasks/validation';
import { createDefaultTasksConfig } from './modules/tasks/types';
import { SingleInstance } from './core/instance';
import { RuntimeRepository } from './modules/tasks/repository';
import { CommandSupervisor } from './core/command';
import { editTasks, deleteEntity } from './modules/tasks/editor';
import type { TasksConfig } from './modules/tasks/types';

const log = new Logger('main');
const APP_TITLE = 'WinTool';
let tray: Tray | null = null;
let desktop: DesktopWindow | null = null;
let config: ConfigStore | null = null;
const notifier = new Notifier();
const instance = new SingleInstance(() => desktop?.show());
const commands = new CommandSupervisor(paths.dataDir);

function alertBox(message: string): void {
  try {
    launchDetached(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${message.replace(/'/g, "''")}','${APP_TITLE}')`,
      ],
      log,
    );
  } catch {
    // 提示失败不影响退出
  }
}

async function main(): Promise<void> {
  ensureDirs();

  if (!await instance.acquire()) {
    // 重复双击应唤回主窗口,而不是让用户误以为程序没有打开。
    log.info('已有实例,已请求显示工具箱窗口');
    process.exit(0);
  }

  // 旧 shutdown 命名空间原样保留，新模块只调度 tasks，避免升级后执行旧计划。
  const store = new ConfigStore({ tasks: validateTasks }, { modules: { tasks: createDefaultTasksConfig() } });
  config = store;
  store.load();

  const tasksModule = new TasksModule({
    store: new RuntimeRepository({ database: paths.taskDatabasePath, history: paths.taskHistoryPath, cursors: paths.taskStatePath }),
    execute: commands.execute, dataDir: paths.dataDir, logger: new Logger('tasks'),
  });
  registerModule(tasksModule);

  desktop = new DesktopWindow({
    getState: () => ({ tasks: tasksModule.getUiState(), configuration: store.snapshot() }),
    onAction: async (message) => {
      if (message.action === 'saveEntity' || message.action === 'validateEntity' || message.action === 'deleteEntity') {
        store.checkRevision(message.revision);
        const current = store.get<TasksConfig>('tasks') ?? createDefaultTasksConfig();
        const next = message.action === 'deleteEntity' ? deleteEntity(current, message.edit) : editTasks(current, message.edit);
        if (message.action === 'validateEntity') return '配置检查通过。';
        store.saveModule('tasks', next, message.revision);
        return '设置已保存';
      }
      if (message.action === 'previewDraft' || message.action === 'runDraft') {
        // 草稿运行不写配置，但仍绑定当前版本，外部修改后拒绝执行界面未确认的内容。
        store.checkRevision(message.revision);
        if (message.action === 'previewDraft') {
          const messageText = tasksModule.previewDraft(message.edit, message.mode);
          return { message: messageText, data: { token: message.edit.id, revision: message.revision } };
        }
        return tasksModule.runDraft(message.edit, message.mode);
      }
      if (message.action === 'previewDirect' || message.action === 'runDirect') {
        store.checkRevision(message.revision);
        if (message.action === 'previewDirect') {
          const messageText = tasksModule.previewDirect(message.targetType, message.targetId, message.mode);
          return { message: messageText, data: { token: `${message.targetType}:${message.targetId}`, revision: message.revision } };
        }
        return tasksModule.runDirect(message.targetType, message.targetId, message.mode);
      }
      if (message.action === 'setPlanEnabled') {
        // 列表内开关只改启用状态，不覆盖当前页面草稿中的其他字段。
        store.checkRevision(message.revision);
        const current = store.get<TasksConfig>('tasks') ?? createDefaultTasksConfig();
        if (!current.plans.some(plan => plan.id === message.planId)) throw new Error('任务不存在，请重新载入。');
        store.saveModule('tasks', editTasks(current, { kind: 'plan', id: message.planId, values: { enabled: message.enabled } }), message.revision);
        return message.enabled ? '任务已启用。' : '任务已停用。';
      }
      if (message.action === 'saveJson') {
        store.saveText(message.configText ?? '', message.revision);
        return '配置已保存并应用。';
      }
      if (message.action === 'validateJson' || message.action === 'formatJson') {
        const root = store.parse(message.configText ?? '');
        return message.action === 'formatJson'
          ? { message: '配置已格式化，保存后生效。', data: JSON.stringify(root, null, 2) }
          : '配置检查通过。';
      }
      if (message.action === 'openConfig') {
        launchDetached('notepad.exe', [paths.configPath], log);
        return '已打开配置文件';
      }
      if (message.action === 'openData') {
        launchDetached('explorer.exe', [paths.dataDir], log);
        return '已打开配置目录';
      }
      if (message.action === 'openLogs') {
        launchDetached('explorer.exe', [paths.logDir], log);
        return '已打开日志文件夹';
      }
      if (message.action === 'quit') {
        void quit();
        return '正在退出';
      }
      if (message.action === 'getRun') return { message: '', data: await tasksModule.getRun(message.runId) };
      if (message.action === 'runNow' || message.action === 'testRun' || message.action === 'previewRun') {
        store.checkRevision(message.revision);
        const result = await tasksModule.handleUiAction(message.action, message.planId);
        return message.action === 'previewRun' ? { message: result, data: { planId: message.planId, revision: message.revision } } : result;
      }
      return tasksModule.handleUiAction(message.action, 'runId' in message ? message.runId : undefined);
    },
    onQuit: () => void quit(),
  });
  tray = new Tray({ appTitle: APP_TITLE, modules: listModules(),
    onShowWindow: () => desktop?.show(), onQuit: () => void quit() });

  const ctx: ModuleContext = {
    config: store,
    notify: (title, body) => notifier.notify(title, body),
    logger: log,
    tray: tray.forModule('__app__'), // 占位;initAll 会给每个模块发放绑定其 id 的独立接口
    quit: () => void quit(),
  };

  // 未处理的异步错误记录后继续运行；只有在同步状态不明时才统一退出，避免误触发自动关机。
  process.on('uncaughtException', err => { log.error('未捕获异常', err); void quit(1); });
  process.on('unhandledRejection', reason => { log.error('未处理的 Promise 拒绝', reason); });
  process.on('SIGINT', () => void quit());
  process.on('SIGTERM', () => void quit());

  const appTray = tray;
  await initAll(ctx, (id) => appTray.forModule(id));
  // 任务状态变化直接推送窗口；窗口自身只在时钟跨日文案上低频兜底。
  tasksModule.onStateChange(() => desktop?.publishState());
  await Promise.all([tray.start(), desktop.start()]);
  // 初始化完整成功之后才开始执行定时任务，启动失败只释放资源。
  await startAll();
  log.info(`${APP_TITLE} 已启动,数据目录: ${paths.dataDir}`);
}

let quitting = false;
async function quit(exitCode = 0): Promise<void> {
  if (quitting) return;
  quitting = true;
  log.info('正在退出...');
  // 清理环节任何一步卡住都不能让窗口和托盘进程永久悬挂；SQLite 事务随进程结束回滚。
  const watchdog = setTimeout(() => {
    log.warn('退出清理超时，强制结束进程');
    process.exit(exitCode);
  }, 20_000);
  // 先停止辅助进程的重建入口，后续清理期间不再拉起新窗口或托盘。
  desktop?.beginStop(); tray?.beginStop();
  try { config?.dispose(); }
  catch (err) { log.warn('配置监听清理失败', err); }
  await disposeAll();
  await commands.dispose();
  // 各资源的清理互不依赖，一个失败也不能阻止其余资源释放。
  const results = await Promise.allSettled([notifier.dispose(), desktop?.stop(), tray?.stop()]);
  for (const result of results) if (result.status === 'rejected') log.warn('程序资源清理失败', result.reason);
  try { await instance.dispose(); } catch (err) { log.warn('单实例资源清理失败', err); }
  clearTimeout(watchdog);
  process.exit(exitCode);
}

main().catch(async (err) => {
  log.error('启动失败', err);
  alertBox('WinTool 启动失败,详情见日志文件。');
  await quit(1);
});
