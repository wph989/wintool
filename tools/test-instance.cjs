const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createTestEnvironment, waitUntil } = require('./test-helpers.cjs');
const check = createTestEnvironment('instance-check');
const { ensureDirs, paths } = require('../dist/core/paths');
const { SingleInstance } = require('../dist/core/instance');
ensureDirs();
const winners = path.join(check.root, 'winners.txt');
const requests = path.join(check.root, 'requests.txt');
const fixture = path.join(check.root, 'instance.cjs');
const children = [];
const errors = [];
let instance;

// 四个真实进程同时竞争同一数据目录，覆盖文件检查无法保障的竞争窗口。
fs.writeFileSync(fixture, `
const fs = require('node:fs');
const { SingleInstance } = require(${JSON.stringify(require.resolve('../dist/core/instance'))});
const instance = new SingleInstance(() => fs.appendFileSync(${JSON.stringify(requests)}, 'shown\\n', 'utf8'));
(async () => {
  if (!await instance.acquire()) return process.exit(0);
  fs.appendFileSync(${JSON.stringify(winners)}, process.pid + '\\n', 'utf8');
  const deadline = setTimeout(async () => { await instance.dispose(); process.exit(2); }, 10000);
  process.on('message', async message => {
    if (message === 'stop') { clearTimeout(deadline); await instance.dispose(); process.exit(0); }
  });
})().catch(error => { console.error(error); process.exit(1); });
`, 'utf8');

async function main() {
  for (let i = 0; i < 4; i++) {
    const child = fork(fixture, [], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    child.stderr.on('data', data => errors.push(data.toString('utf8')));
    children.push(child);
  }
  await waitUntil(() => fs.existsSync(winners) && children.filter(child => child.exitCode !== null).length === 3,
    '四个竞争实例仅保留一个主实例', 8000);
  const winningPids = fs.readFileSync(winners, 'utf8').trim().split(/\s+/).map(Number);
  assert.equal(winningPids.length, 1, errors.join(''));
  const winner = children.find(child => child.pid === winningPids[0]);
  assert.ok(winner && winner.exitCode === null);
  assert.ok(children.every(child => child === winner || child.exitCode === 0), errors.join(''));
  assert.equal(fs.readFileSync(requests, 'utf8').trim().split(/\s+/).length, 3, '其余实例须通过管道唤回主实例');
  winner.send('stop');
  await waitUntil(() => winner.exitCode !== null, '主实例清理退出');
  assert.equal(winner.exitCode, 0);
  const oldLock = path.join(paths.dataDir, 'wintool.lock');
  assert.equal(fs.existsSync(oldLock), false);
  fs.writeFileSync(oldLock, `${process.pid} unrelated`, 'utf8');
  instance = new SingleInstance(() => {});
  assert.equal(await instance.acquire(), true, '残留 PID 文件不能阻止重新启动');
  await instance.dispose();
  assert.equal(fs.existsSync(oldLock), true, '旧协议文件不再参与新实例的生命周期');
  console.log('通过：四进程竞争、唯一实例、管道唤回、忽略无关 PID 文件、退出释放管道。');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await instance?.dispose();
  for (const child of children) if (child.exitCode === null) child.kill();
  await Promise.all(children.map(child => child.exitCode !== null ? undefined : new Promise(resolve => child.once('exit', resolve))));
  check.cleanup();
});
