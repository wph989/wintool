const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createTestEnvironment, waitUntil } = require('./test-helpers.cjs');
const check = createTestEnvironment('tasks-check');
const { ConfigStore } = require('../dist/core/config');
const { ensureDirs, paths } = require('../dist/core/paths');
const { TaskEngine } = require('../dist/modules/tasks/engine');
const { RuntimeRepository } = require('../dist/modules/tasks/repository');
const { validateTasks } = require('../dist/modules/tasks/validation');
const { createDefaultTasksConfig, isActive } = require('../dist/modules/tasks/types');
const { occurrence, isExpired } = require('../dist/modules/tasks/time');
const { presentTasks } = require('../dist/modules/tasks/presentation');
const { waitAbsolute, waitDuration } = require('../dist/modules/tasks/clock');
const { ScheduleObserver } = require('../dist/modules/tasks/scheduler');
const { FlowRunner } = require('../dist/modules/tasks/runner');
const { parseLocalDateTime } = require('../dist/core/time');
const ok = { code: 0, timedOut: false, outputTail: '成功' };
const command = (id, extra = {}) => ({ id, name: id, shell: 'cmd', script: id, ...extra });
const plan = (id, targetId, extra = {}) => ({ id, name: id, targetType: 'command', targetId, type: 'once', at: '2030-01-01T10:00:00', enabled: false, ...extra });
const log = { info() {}, warn() {}, error() {} };
let engine, store, repository, sequence = 0;
let now = new Date(2030, 0, 1, 10).getTime();
const clock = { wall: () => now, monotonic: () => performance.now(), sleep: (ms, signal) => delay(ms, undefined, { signal }) };
async function setup(cfg, execute = async () => ok, reuse) {
  await engine?.dispose(); store?.dispose();
  fs.writeFileSync(paths.configPath, JSON.stringify({ marker: '保留', modules: { tasks: cfg, shutdown: { old: true } } }), 'utf8');
  store = new ConfigStore({ tasks: validateTasks }); store.load();
  const database = reuse ?? path.join(paths.dataDir, 'test-' + (++sequence) + '.sqlite');
  repository = new RuntimeRepository({ database, history: paths.taskHistoryPath, cursors: paths.taskStatePath });
  engine = new TaskEngine({ config: store, store: repository, execute, dataDir: paths.dataDir, logger: log, notify() {}, clock });
  await engine.initialize(); assert.equal(engine.getState().storageError, ''); return database;
}
async function finished(count = 1) {
  await waitUntil(() => engine.getState().runs.length >= count && engine.getState().activeCount === 0 && engine.getState().runs.every(run => !isActive(run.status)), '流程结束', 10000);
  return Promise.all(engine.getState().runs.map(run => engine.detail(run.id)));
}
async function save(cfg) { engine.saveConfig(cfg, store.revision); }
(async () => {
  ensureDirs(); validateTasks(createDefaultTasksConfig());
  for (const invalid of ['2030-02-30T12:00','2030-13-01T12:00','2030-01-01T12:00:60']) assert.equal(parseLocalDateTime(invalid),null);
  assert.equal(parseLocalDateTime('0099-01-01T00:00').getFullYear(),99);
  for (const codes of [[],[-1],[1.5],['0'],[2147483648],Array(257).fill(0)]) assert.throws(()=>validateTasks({commands:[command('x',{successExitCodes:codes})],flows:[],plans:[]}));
  const weekly=plan('week','x',{type:'weekly',time:'12:00:00',weekdays:[1]});
  const sunday=new Date(2030,0,6,13).getTime();
  assert.equal(new Date(occurrence(weekly,sunday,'next')).getDay(),1);
  assert.equal(new Date(occurrence(weekly,sunday,'previous')).getDay(),1);
  const observer=new ScheduleObserver();
  const observing={commands:[command('x')],flows:[],plans:[plan('observe','x',{enabled:true,at:'2030-01-01T10:00:01'})]};
  observer.observe(observing,{},new Set(),now);
  observer.apply(observing,{...observing,paused:true}); observer.apply({...observing,paused:true},observing);
  assert.equal(observer.observe(observing,{},new Set(),now+2400)[0].skip,true,'两次轮询之间暂停再恢复也须遵守错过策略');
  assert.equal(observer.observe(observing,{},new Set([`observe:${now+1000}`]),now+2400).length,0,'提交中的触发参与去重');
  const stalled=new ScheduleObserver();
  stalled.observe(observing,{},new Set(),now,1000);
  assert.equal(stalled.observe(observing,{},new Set(),now+5000,6000)[0].skip,false,'短暂事件循环卡顿允许晚一点执行');
  const slept=new ScheduleObserver();
  slept.observe(observing,{},new Set(),now,1000);
  assert.equal(slept.observe(observing,{},new Set(),now+60000,2000)[0].skip,true,'系统休眠后仍按错过策略跳过');
  assert.equal(createDefaultTasksConfig().maxConcurrent, 2);
  assert.throws(() => validateTasks({ commands: [command('x')], flows: [], plans: [plan('p', 'x', { step: { timeoutSec: -1 } })] }), /超时/);
  const cfg = { commands: [command('a'), command('power', { skipOnTest: true }), command('b')], flows: [{ id: 'f', name: '流程', steps: [{ commandId: 'a' }, { commandId: 'power' }, { commandId: 'b', delaySec: 1 }] }], plans: [plan('p', 'f', { targetType: 'flow' })] };
  const calls = [];
  await setup(cfg, async (text, timeout) => { calls.push({ text, timeout, at: performance.now() }); return ok; });
  assert.equal(engine.getState().runs.length, 0, '初始化不能启动计划');
  const presentedPlan = engine.getState().plans.find(item => item.id === 'p');
  assert.equal(presentedPlan.displayNext, '已停用');
  assert.equal(presentedPlan.displayDot, 'off');
  assert.equal(presentedPlan.nextAt, 0);
  // 列表文案用相对日期，秒为 00 时省略；一次性任务的时间由下次执行行承担。
  const shown = presentTasks({ commands: [command('x')], flows: [], plans: [
    { ...plan('daily', 'x'), type: 'daily', time: '10:30:00', enabled: true },
    { ...plan('tomorrow', 'x'), at: '2030-01-02T22:00:00', enabled: true }] }, [], 0, 0, '', new Date(2030, 0, 1, 9).getTime());
  assert.equal(shown.plans[0].displayNext, '今天 10:30');
  assert.equal(shown.plans[0].displayType, '每天 10:30');
  assert.equal(shown.plans[1].displayNext, '明天 22:00');
  assert.equal(shown.plans[1].displayType, '仅一次 · 1月2日');
  await engine.runNow('p', true); let runs = await finished();
  assert.deepEqual(calls.map(item => item.text), ['a', 'b']); assert.equal(calls[0].timeout, 180);
  assert.ok(calls[1].at - calls[0].at >= 950); assert.equal(runs[0].steps[1].status, 'simulated');
  assert.equal(engine.getState().runs[0].steps, undefined);

  // 草稿和命令库内容都可以直接运行：不保存配置，快照固定提交时的内容与执行方式。
  const draftCalls = [];
  await setup({ commands: [command('lib')], flows: [{ id: 'f', name: '流程', steps: [{ commandId: 'lib' }] }], plans: [] },
    async text => { draftCalls.push(text); return ok; });
  const draftEdit = { kind: 'plan', id: 'draft-run', values: { name: '草稿任务', targetType: 'command', targetId: 'lib', enabled: true, testMode: true }, schedule: { kind: 'daily', time: '23:00:00' } };
  assert.match(engine.previewDraft(draftEdit, 'drill'), /模式：演练/);
  assert.match(engine.previewDirect('command', 'lib', 'actual'), /模式：实际执行/);
  await engine.runDraft(draftEdit, 'actual'); runs = await finished();
  assert.deepEqual(draftCalls, ['lib']); assert.equal(runs[0].testMode, false); assert.equal(runs[0].planId, 'draft-run');
  assert.equal(engine.getState().config.plans.length, 0, '运行草稿不能写入配置');
  await engine.runDirect('flow', 'f', 'drill'); runs = await finished(2);
  assert.deepEqual(draftCalls, ['lib', 'lib']); assert.equal(runs.find(run => !run.planId).testMode, true);
  await assert.rejects(() => engine.runDirect('command', 'missing', 'actual'), /不存在/);

  const retry = structuredClone(cfg); retry.flows[0].steps = [{ commandId: 'a', maxRetries: 2, retryIntervalSec: 1, onFailure: 'continue', timeoutSec: 0 }, { commandId: 'b' }];
  let attempts = 0;
  await setup(retry, async text => { if (text === 'a') { attempts++; return { ...ok, code: 9 }; } return ok; });
  await engine.runNow('p'); runs = await finished(); assert.equal(attempts, 3); assert.equal(runs[0].status, 'partial');
  retry.flows[0].steps[0].maxRetries = 0; retry.flows[0].steps[0].onFailure = 'stop';
  await setup(retry, async () => { throw new Error('执行器故障'); }); await engine.runNow('p'); runs = await finished();
  assert.equal(runs[0].status, 'failed'); assert.ok(runs[0].steps.every(step => !isActive(step.status))); assert.ok(runs[0].steps[0].attempts[0].endedAt);
  attempts=0;
  const succeeds={commands:[command('x',{successExitCodes:[0,7]})],flows:[],plans:[plan('retry','x',{step:{maxRetries:1,retryIntervalSec:1}})]};
  await setup(succeeds,async()=>({...ok,code:++attempts===1?9:7}));
  await engine.initialize(); await engine.runNow('retry'); runs=await finished();
  assert.equal(attempts,2); assert.equal(runs[0].status,'succeeded'); assert.equal(runs[0].steps[0].attempts[1].exitCode,7);

  let active = 0, peak = 0, releaseParallel; const parallelGate = new Promise(resolve => { releaseParallel = resolve; });
  const parallel = { commands: ['a','b','c'].map(id => command(id)), flows: [], plans: ['a','b','c'].map(id => plan(id,id)), maxConcurrent: 2 };
  await setup(parallel, async () => { peak = Math.max(peak, ++active); if (active === 2) releaseParallel(); await parallelGate; active--; return ok; });
  await Promise.all(['a','b','c'].map(id => engine.runNow(id))); await finished(3); assert.equal(peak, 2);

  let release;
  const shared = structuredClone(cfg); shared.plans.push(plan('other','f', { targetType: 'flow' }));
  await setup(shared, async () => new Promise(resolve => { release = resolve; }));
  await engine.runNow('p'); await waitUntil(() => release, '首步启动');
  assert.match(await engine.runNow('other'), /同一目标/);
  const changed = structuredClone(shared); changed.commands[2].script = 'updated'; await save(changed);
  const runId = engine.getState().runs.find(run => isActive(run.status)).id;
  assert.equal((await engine.detail(runId)).steps[2].command.script, 'b'); engine.cancel(runId); release(ok);
  runs = await finished(2); assert.equal(runs.find(run => run.id === runId).status, 'canceled');
  assert.ok(runs.find(run => run.id === runId).steps.every(step => !isActive(step.status)));

  let executions = 0;
  const once = { commands: [command('x'),command('y')], flows: [], plans: [plan('once','x', { enabled: true, missed: 'once' })] };
  const database = await setup(once, async () => { executions++; return ok; }); engine.tick(); await finished();
  once.plans[0].targetId='y'; await save(once); engine.tick(); await delay(30); assert.equal(executions, 1, '修改目标不能重新触发同一时刻');
  await setup(once, async () => { executions++; return ok; }, database); engine.tick(); await delay(30); assert.equal(executions, 1, '重启不重跑');
  once.commands[1].script='new script'; once.plans[0].name='重新命名'; once.plans[0].testMode=true;
  once.plans[0].step={maxRetries:1}; await save(once); engine.tick(); await delay(20);
  assert.equal(executions,1,'名称、脚本、演练模式及选项变化不能重置游标');
  once.plans[0].at='2030-01-01T10:00:01'; now+=1000; await save(once); engine.tick(); await finished(2);
  assert.equal(executions,2,'更新为更高的发生时间后形成新触发');

  const missed = { commands: [command('x'),command('y')], flows: [], plans: [plan('skip','x',{enabled:true}),plan('catch','y',{enabled:true,missed:'once'})] };
  now += 3600000; executions=0; await setup(missed, async () => { executions++; return ok; }); engine.tick(); runs=await finished(2);
  assert.equal(executions,1); assert.ok(runs.some(run => run.status==='skipped'));
  const today = { ...once, plans: [plan('today','x',{enabled:true,sameDayOnly:true,missed:'once'})] };
  now = new Date(2030,0,2).getTime(); await setup(today); engine.tick(); assert.equal(engine.getState().runs.length,0);
  assert.equal(isExpired(today.plans[0], now),true); assert.equal(occurrence(today.plans[0],now,'previous'),undefined);
  await assert.rejects(engine.runNow('today'), /已过期/);

  now = new Date(2030,0,1,10,0,1).getTime(); executions=0; await setup(once,async () => { executions++; return ok; });
  const claim=repository.claim.bind(repository); let blocked=true;
  repository.claim=async (...args) => { if (blocked) throw new Error('模拟存储暂不可用'); return claim(...args); };
  engine.tick(); await waitUntil(() => engine.getState().storageError, '存储失败'); engine.tick(); assert.equal(executions,0);
  assert.equal((await repository.initialize(now)).cursors.once,undefined); blocked=false;
  await finished(); assert.equal(executions,1,'存储恢复后提交原触发，不能丢失也不能重复');

  // 第一条命令返回后模拟持续存储故障，不能越过下一命令的持久化边界。
  let saveBlocked=false; executions=0;
  await setup(cfg,async()=>{executions++;saveBlocked=true;return ok;});
  const saveRun=repository.save.bind(repository);
  repository.save=async(...args)=>{if(saveBlocked)throw new Error('状态提交失败');return saveRun(...args);};
  await engine.runNow('p'); await waitUntil(()=>engine.getState().storageError,'步骤状态提交失败');
  const interruptedId=engine.getState().runs[0].id; engine.cancel(interruptedId);
  await delay(30); assert.equal(executions,1,'存储故障期间不能启动后续命令');
  saveBlocked=false; runs=await finished(); assert.equal(runs[0].status,'canceled'); assert.ok(runs[0].steps.every(step=>!isActive(step.status)));

  executions=0;
  const corrupt=await setup(once,async()=>{executions++;return ok;});
  await engine.dispose();
  fs.writeFileSync(corrupt,'not sqlite','utf8');
  repository=new RuntimeRepository({database:corrupt,history:paths.taskHistoryPath,cursors:paths.taskStatePath});
  engine=new TaskEngine({config:store,store:repository,execute:async()=>{executions++;return ok;},dataDir:paths.dataDir,logger:log,notify(){},clock});
  await engine.initialize(); assert.ok(engine.getState().storageError);
  await assert.rejects(engine.runNow('once')); engine.tick(); assert.equal(executions,0);
  engine.togglePause(); assert.equal(store.get('tasks').paused,true,'运行库损坏不影响配置编辑');

  const controller=new AbortController(); let wall=1000, mono=0, wake;
  const fake={wall:()=>wall,monotonic:()=>mono,sleep:()=>new Promise(resolve=>{wake=resolve;})};
  let ended=false; const absolute=waitAbsolute(fake,2000,controller.signal).then(()=>{ended=true;});
  wall=0; wake(); await Promise.resolve(); assert.equal(ended,false); wall=2000; wake(); await absolute;
  ended=false; const duration=waitDuration(fake,1000,controller.signal).then(()=>{ended=true;});
  wall=999999; wake(); await Promise.resolve(); assert.equal(ended,false); mono=1000; wake(); await duration;
  let elapsed=0, storageDelayed=false; const starts=[];
  const relativeClock={wall:()=>now+elapsed,monotonic:()=>elapsed,sleep:async(ms)=>{elapsed+=ms;}};
  const flowRunner=new FlowRunner({execute:async()=>{starts.push(elapsed);return ok;},clock:relativeClock,dataDir:paths.dataDir,logger:log,maxConcurrent:()=>1,changed(){}});
  const timed={id:'clock',name:'clock',targetKey:'flow:clock',createdAt:now,plannedAt:now,testMode:false,status:'waiting',steps:[{command:command('a'),settings:{commandId:'a'},status:'waiting',attempts:[]},{command:command('b'),settings:{commandId:'b',delaySec:10},status:'waiting',attempts:[]}]};
  await flowRunner.run(timed,new AbortController().signal,async()=>{if(!storageDelayed&&timed.steps[0].attempts[0]?.endedAt){elapsed+=5000;storageDelayed=true;}},()=>false);
  assert.equal(starts[1]-starts[0],10000,'相对间隔从命令结束计算，不能在慢提交后重新开始');

  let abortCalls=0;
  await setup(once, async (_text,_timeout,_log,signal)=>{abortCalls++; await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true})); return {...ok,code:1116};});
  const first=engine.abortShutdown(); assert.equal(engine.abortShutdown(),first); await engine.dispose(); await first; assert.equal(abortCalls,1);
  console.log('通过：任务模型、演练跳过、间隔、重试/失败策略、异常收尾、并发、快照、取消、稳定游标与重启、错过、跨日、存储重试、双时钟及控制命令退出。');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{await engine?.dispose();store?.dispose();check.cleanup();});
