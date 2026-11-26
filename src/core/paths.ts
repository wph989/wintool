import * as path from 'path';
import * as fs from 'fs';

/** 运行数据统一放在用户目录，程序移动位置时仍使用同一份配置和历史。 */
const appData = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');

export const paths = {
  dataDir: path.join(appData, 'wintool'),
  logDir: path.join(appData, 'wintool', 'logs'),
  configPath: path.join(appData, 'wintool', 'config.json'),
  taskHistoryPath: path.join(appData, 'wintool', 'task-history.json'),
  taskStatePath: path.join(appData, 'wintool', 'task-schedule-state.json'),
  taskDatabasePath: path.join(appData, 'wintool', 'runtime.sqlite'),
  trayBinDir: path.join(appData, 'wintool', 'traybin'),
  windowScriptPath: path.join(appData, 'wintool', 'ui.ps1'),
  windowLayoutPath: path.join(appData, 'wintool', 'workspace.xaml'),
  windowIconPath: path.join(appData, 'wintool', 'icon.ico'),
};

export function ensureDirs(): void {
  for (const dir of [paths.dataDir, paths.logDir, paths.trayBinDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
