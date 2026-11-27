const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createTestEnvironment } = require('./test-helpers.cjs');
const check = createTestEnvironment('config-check');
const { ConfigStore } = require('../dist/core/config');
const { ensureDirs, paths } = require('../dist/core/paths');
const { validateTasks } = require('../dist/modules/tasks/validation');
const { createDefaultTasksConfig } = require('../dist/modules/tasks/types');
const { parseWindowAction } = require('../dist/core/protocol');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  ensureDirs();
  const store = new ConfigStore({ tasks: validateTasks }, { modules: { tasks: createDefaultTasksConfig() } });
  try {
    store.load();
    assert.equal(store.get('tasks').maxConcurrent, 2);
    assert.equal(store.get('constructor'), undefined);
    const root = { marker: '保留', modules: { tasks: { ...createDefaultTasksConfig(), extra: { value: 42 } }, shutdown: { old: true } } };
    fs.writeFileSync(paths.configPath, JSON.stringify(root), 'utf8'); await delay(700);
    const draft = store.get('tasks'); const revision = store.revision;
    draft.extra.value = 99;
    assert.equal(store.get('tasks').extra.value, 42);
    assert.throws(() => store.saveText('{broken', revision));
    const rename = fs.renameSync;
    try { fs.renameSync = () => { throw new Error('模拟替换失败'); }; assert.throws(() => store.saveModule('tasks', draft, revision), /替换失败/); }
    finally { fs.renameSync = rename; }
    assert.equal(store.get('tasks').extra.value, 42);
    root.modules.tasks.commands[0].script = 'external-edit';
    fs.writeFileSync(paths.configPath, JSON.stringify(root), 'utf8');
    assert.throws(() => store.saveModule('tasks', draft, revision), /重新载入/);
    store.updateModule('tasks', latest => ({ ...latest, paused: true }));
    assert.equal(store.get('tasks').commands[0].script, 'external-edit');
    assert.equal(store.get('tasks').paused, true);
    assert.equal(JSON.parse(fs.readFileSync(paths.configPath, 'utf8')).modules.shutdown.old, true);
    // 在临时文件写完后插入外部修改，覆盖最后一次核对之前的真实竞争路径。
    const write = fs.writeFileSync; const before = fs.readFileSync(paths.configPath, 'utf8');
    try {
      fs.writeFileSync = (file, ...args) => { const result = write(file, ...args); if (String(file).endsWith('.tmp')) { const changed = JSON.parse(before); changed.marker = '并发修改'; write(paths.configPath, JSON.stringify(changed), 'utf8'); } return result; };
      assert.throws(() => store.saveModule('tasks', store.get('tasks'), store.revision), /重新载入/);
    } finally { fs.writeFileSync = write; }
    assert.equal(JSON.parse(fs.readFileSync(paths.configPath, 'utf8')).marker, '并发修改');
    fs.writeFileSync(paths.configPath, '{broken', 'utf8'); await delay(700);
    assert.ok(store.error);
    assert.throws(() => store.saveModule('tasks', root.modules.tasks, revision), /配置文件存在错误/);
    store.saveText(JSON.stringify(root), store.revision); assert.equal(store.error, '');
    // 目标被外部程序短暂占用时，原子替换应重试而不是直接报错。
    const busyRename = fs.renameSync; let busyAttempts = 0;
    try {
      fs.renameSync = (from, to) => {
        if (++busyAttempts === 1) { const error = new Error('模拟文件被占用'); error.code = 'EPERM'; throw error; }
        return busyRename(from, to);
      };
      const busyTasks = store.get('tasks'); busyTasks.maxConcurrent = 3;
      store.saveModule('tasks', busyTasks, store.revision);
    } finally { fs.renameSync = busyRename; }
    assert.equal(busyAttempts, 2);
    assert.equal(store.get('tasks').maxConcurrent, 3);
    assert.throws(() => parseWindowAction({ action: 'runNow', taskId: 'p' }), /标识/);
    assert.throws(() => parseWindowAction({ requestId: 'a', action: 'runNow', planId: 'p' }), /版本/);
    assert.equal(parseWindowAction({ requestId: 'a', action: 'runNow', planId: 'p', revision: store.revision }).planId, 'p');
    assert.equal(parseWindowAction({ requestId: 'a', action: 'setPlanEnabled', planId: 'p', enabled: false, revision: 1 }).enabled, false);
    assert.throws(() => parseWindowAction({ requestId: 'a', action: 'setPlanEnabled', planId: 'p', revision: 1 }), /布尔/);
    assert.throws(() => parseWindowAction({ requestId: 'a', action: 'setPlanEnabled', planId: 'p', enabled: true }), /版本/);
    console.log('通过：配置版本边界、写盘期间外部修改、最新字段更新、失败保护、无效 JSON 修复及请求校验。');
  } finally { store.dispose(); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => check.cleanup());
