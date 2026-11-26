const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const { RuntimeRepository } = require('../dist/modules/tasks/repository');
const { RuntimeDatabase } = require('../dist/modules/tasks/runtime-database');
const { createTestEnvironment, waitUntil } = require('./test-helpers.cjs');
const check = createTestEnvironment('storage-boundaries-check');
const files = { database: path.join(check.root,'runtime.sqlite'), history: path.join(check.root,'history.json'), cursors: path.join(check.root,'cursor.json') };
const record = (id,status='succeeded') => ({id,name:id,planId:'p',targetKey:'command:c',plannedAt:1000,createdAt:1000,testMode:false,status,steps:[{command:{id:'c',name:'命令',shell:'cmd',script:'echo c'},settings:{commandId:'c'},status,attempts:[]}]});
let repository, locker, database, crash;
(async()=>{
  repository = new RuntimeRepository(files); await repository.initialize(2000);
  locker = new DatabaseSync(files.database); locker.exec('BEGIN IMMEDIATE');
  let settled=false;
  const slow=repository.claim(record('slow'),{planId:'p',at:1000}).finally(()=>{settled=true;});
  let ticks=0; const timer=setInterval(()=>ticks++,5);
  await delay(120); clearInterval(timer);
  assert.ok(ticks>=5,'SQLite 等待锁期间主线程定时器须继续响应'); assert.equal(settled,false);
  locker.exec('COMMIT'); locker.close(); locker=undefined;
  await slow;
  // 模拟事务尚未 COMMIT 就只强制结束存储进程，游标和运行必须共同回滚。
  const fixture=path.join(check.root,'crash.cjs');
  fs.writeFileSync(fixture, `const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(${JSON.stringify(files.database)}); db.exec('BEGIN IMMEDIATE'); db.prepare('INSERT INTO cursors(plan_id,at) VALUES(?,?)').run('crash',2000); db.prepare('INSERT INTO runs(id,created_at,status,version,record) VALUES(?,?,?,?,?)').run('crash',2000,'succeeded',1,${JSON.stringify(JSON.stringify(record('crash')))}); process.send('ready'); setInterval(()=>{},1000);`, 'utf8');
  crash=fork(fixture,[],{windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});
  await new Promise((resolve,reject)=>{crash.once('message',resolve);crash.once('error',reject);crash.once('exit',code=>reject(new Error('事务替身提前退出：'+code)));});
  const closed=new Promise(resolve=>crash.once('close',resolve)); assert.ok(crash.kill()); await closed;
  await repository.close(); repository=undefined;
  repository=new RuntimeRepository(files); const recovered=await repository.initialize(3000);
  assert.equal(recovered.cursors.p,1000); assert.equal(recovered.cursors.crash,undefined); assert.equal(await repository.detail('crash'),undefined);
  await repository.close(); repository=undefined;
  // 使用真实 64 MiB 预算与多步骤、多尝试正文，验证清理按尝试结束时间排序。
  const budgetFiles={...files,database:path.join(check.root,'budget.sqlite')};
  database=new RuntimeDatabase(budgetFiles); database.initialize(3000);
  const large=record('large'); const body='x'.repeat(1024*1024);
  large.steps=Array.from({length:4},(_,si)=>({...structuredClone(large.steps[0]),attempts:Array.from({length:20},(_,ai)=>({startedAt:1000,endedAt:1000+si*20+ai,exitCode:0,outputTail:body}))}));
  database.claim(large);
  assert.equal(database.db.prepare('SELECT sum(output_bytes) AS n FROM attempts').get().n,64*1024*1024);
  const detail=database.detail('large');
  assert.equal(detail.steps[0].attempts.filter(a=>a.outputPruned).length,16); assert.equal(detail.steps[3].attempts[19].outputTail.length,body.length);
  // 活动运行必须全部保留，即使总数大于常规历史上限。
  for(let index=0;index<101;index++) database.claim({...record('active'+index,'waiting'),createdAt:2000+index});
  assert.equal(database.summaries().length,101); assert.ok(database.summaries().every(run=>run.status==='waiting'));
  console.log('通过：真实慢存储期间主线程响应、进程中断事务回滚、64 MiB 正文预算、按时间裁剪及保留全部活动运行。');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  if(crash?.exitCode===null)crash.kill(); locker?.close(); database?.close(); await repository?.close(); check.cleanup();
});
