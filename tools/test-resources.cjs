const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { createTestEnvironment, waitUntil } = require('./test-helpers.cjs');
const check = createTestEnvironment('resources-check');
const { ensureDirs } = require('../dist/core/paths');
const processTools = require('../dist/core/process');
ensureDirs();
const originalSpawn = childProcess.spawn;
const originalTerminate = processTools.terminateProcessTree;
const systrayPath = require.resolve('systray2');
const originalSystray = require.cache[systrayPath];
const messages = [];
const notifications = [];
let activeNotifications = 0;
let maxActiveNotifications = 0;
let blocked = false;
let window;
let notifier;
let tray;

function finish(child, code = 0) {
  if (child.exitCode !== null) return;
  child.exitCode = code;
  child.stdout.end(); child.stderr.end();
  if (child.notification) activeNotifications--;
  child.emit('exit', code); child.emit('close', code);
}

// 只模拟进程和 IPC，不显示通知或窗口；真实进程树清理由 runtime 回归验证。
childProcess.spawn = (file, args) => {
  assert.equal(file, 'powershell.exe');
  const child = new EventEmitter();
  child.exitCode = null; child.signalCode = null;
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let hostEntry;
  const windowMode = args.includes('-File');
  child.stdin = new Writable({ write(chunk, encoding, callback) {
    const message = JSON.parse(chunk.toString('utf8'));
    if (windowMode) messages.push(message);
    else {
      hostEntry.toasts.push(message);
      // 常驻通知宿主通过 stdout 回执；模拟进程退出后不再回执。
      queueMicrotask(() => { if (child.exitCode === null) child.stdout.write('ok\n'); });
    }
    callback();
  } });
  Object.defineProperty(child.stdin, 'writableNeedDrain', { get: () => blocked });
  if (windowMode) queueMicrotask(() => child.stdout.write('{"type":"ready"}\n'));
  else {
    child.notification = true;
    activeNotifications++;
    maxActiveNotifications = Math.max(maxActiveNotifications, activeNotifications);
    hostEntry = { child, script: Buffer.from(args.at(-1), 'base64').toString('utf16le'), toasts: [] };
    notifications.push(hostEntry);
  }
  return child;
};
processTools.terminateProcessTree = async child => { finish(child, 1); };

let fakeTray;
class FakeTray {
  constructor(options) { this.options = options; this.actions = []; this.process = null; fakeTray = this; }
  async ready() {}
  async onClick(handler) { this.click = handler; return this; }
  onError() {}
  onExit(handler) { this.exit = handler; }
  async sendAction(action) { this.actions.push(action); return this; }
  async kill() { this.exit?.(); }
}
require.cache[systrayPath] = { id: systrayPath, filename: systrayPath, loaded: true, exports: FakeTray };

async function main() {
  const { DesktopWindow } = require('../dist/core/window');
  let revision = 0;
  let releaseSlow;
  window = new DesktopWindow({ getState: () => ({ tick: revision, configuration: { revision: Math.floor(revision / 2) }, tasks: { config: { marker: '配置' }, runs: [] } }), onQuit() {}, onAction: message => {
    if (message.action === 'getRun') return new Promise(resolve => { releaseSlow = () => resolve({ message: '', data: { id: message.runId, version: 1, name: '运行', targetKey: 'command:c', status: 'succeeded', createdAt: 1000, plannedAt: 1000, testMode: true, steps: [] } }); });
    if (message.action === 'openLogs') throw new Error('模拟操作失败');
    return '完成';
  } });
  await window.start();
  for (let i = 0; i < 10; i++) window.publishState();
  assert.equal(messages.filter(message => message.type === 'state').length, 1, '稳态重复检查不得重复发送配置');
  revision++;
  blocked = true; window.publishState();
  assert.equal(messages.filter(message => message.type === 'state').length, 1, '管道拥堵时不堆积状态');
  blocked = false; window.publishState();
  assert.equal(messages.filter(message => message.type === 'state').length, 2);
  assert.equal(messages.filter(message => message.type === 'state')[1].state.configuration, undefined, '运行变化不得再次传配置');
  window.child.stdout.write('{"type":"action","requestId":"first","action":"openLogs"}\n{"type":"action","requestId":"second","action":"openData"}\n');
  await waitUntil(() => messages.filter(message => message.type === 'result').length === 2, '操作队列在失败后继续运行');
  assert.deepEqual(messages.filter(message => message.type === 'result').map(message => message.success), [false, true]);
  assert.deepEqual(messages.filter(message => message.type === 'result').map(message => message.requestId), ['first', 'second']);
  assert.equal(messages.filter(message => message.type === 'state').length, 4, '操作结果后即使状态相同也须同步');
  blocked = true;
  window.child.stdout.write('{"type":"action","requestId":"third","action":"openData"}\n');
  await waitUntil(() => messages.filter(message => message.type === 'result').length === 3, '管道拥堵期间仍处理操作');
  assert.equal(messages.filter(message => message.type === 'state').length, 4);
  blocked = false;
  window.publishState();
  assert.equal(messages.filter(message => message.type === 'state').length, 5, '恢复通信后须补发被背压延迟的同内容同步');
  window.publishState();
  assert.equal(messages.filter(message => message.type === 'state').length, 5, '补发之后恢复状态去重');
  revision++; window.publishState();
  assert.equal(messages.filter(message => message.type === 'state').at(-1).state.configuration.revision, 1, '版本变化须发布新配置');
  window.child.stdout.write('{"type":"action","requestId":"slow","action":"getRun","runId":"run"}\n{"type":"action","requestId":"cancel","action":"cancelRun","runId":"run"}\n');
  await waitUntil(() => messages.some(message => message.requestId === 'cancel'), '慢详情期间取消仍能完成');
  assert.equal(messages.some(message => message.requestId === 'slow'), false);
  releaseSlow(); await waitUntil(() => messages.some(message => message.requestId === 'slow'), '迟到详情独立返回');
  await window.stop();
  assert.equal(window.stateTimer, null);

  const { Tray } = require('../dist/core/tray');
  tray = new Tray({ appTitle: '测试', modules: [{ id: 'check', label: '测试' }], onShowWindow() {}, onQuit() {} });
  await tray.start();
  await Promise.resolve();
  const api = tray.forModule('check');
  const before = fakeTray.actions.length;
  let clicked = 0;
  api.setMenu([{ title: '菜单', tooltip: '菜单', key: 'action', handler: () => { clicked = 1; } }]);
  api.setTooltip('提示');
  await Promise.resolve();
  assert.equal(fakeTray.actions.length, before + 1, '菜单和提示须合并更新');
  api.setMenu([{ title: '菜单', tooltip: '菜单', key: 'action', handler: () => { clicked = 2; } }]);
  api.setTooltip('提示');
  await Promise.resolve();
  assert.equal(fakeTray.actions.length, before + 1, '相同菜单不得重复发送');
  tray.dispatch({ key: 'action', title: '菜单' });
  assert.equal(clicked, 2, '去重消息不能阻止点击回调更新');
  await tray.stop();

  const { Notifier } = require('../dist/core/notify');
  notifier = new Notifier();
  notifier.notify("O'Reilly & <同步>", '中文通知');
  notifier.notify('第二条', '等待前一个进程退出');
  assert.equal(notifications.length, 1, '通知须复用同一个宿主进程');
  assert.ok(notifications[0].script.includes('ToastNotificationManager'), '通知宿主脚本缺少 Toast API');
  assert.equal(notifications[0].toasts[0].title, "O'Reilly & <同步>", '通知内容必须作为数据传递，不能拼进脚本');
  assert.equal(notifications[0].toasts[0].body, '中文通知');
  finish(notifications[0].child);
  await waitUntil(() => notifications.length === 2, '通知宿主崩溃后重建并继续发送');
  for (let i = 0; i < 100; i++) notifier.notify('近期消息', String(i));
  assert.equal(notifier.pending.length, 20, '通知积压须有固定上限');
  await notifier.dispose();
  assert.equal(activeNotifications, 0);
  assert.equal(maxActiveNotifications, 1);
  assert.equal(notifier.pending.length, 0);
  console.log('通过：状态去重与背压、同内容操作后同步、操作失败隔离、托盘合并更新、通知宿主复用/重建、队列上限和资源释放。');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await window?.stop(); await tray?.stop(); await notifier?.dispose();
  childProcess.spawn = originalSpawn;
  processTools.terminateProcessTree = originalTerminate;
  if (originalSystray) require.cache[systrayPath] = originalSystray; else delete require.cache[systrayPath];
  check.cleanup();
});
