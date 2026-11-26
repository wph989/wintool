const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {fork,spawn}=require('node:child_process');
const {createTestEnvironment,waitUntil,isAlive}=require('./test-helpers.cjs');
const check=createTestEnvironment('runtime-check');
const {CommandSupervisor}=require('../dist/core/command');
const {ensureDirs,paths}=require('../dist/core/paths');
ensureDirs();
const log={info(){},warn(){},error(){}};
const supervisor=new CommandSupervisor(paths.dataDir);
const fixture=path.join(check.root,'进程树.cjs');
const ownerFixture=path.join(check.root,'owner.cjs');
let live=[],owners=[];
fs.writeFileSync(fixture,`
const fs=require('node:fs'); const {spawn}=require('node:child_process');
const file=process.argv[3];fs.appendFileSync(file,process.pid+'\\n','utf8');
if(process.argv[2]!=='leaf'){
 const child=spawn(process.execPath,[__filename,'leaf',file],{stdio:'ignore',windowsHide:true,detached:process.argv[2]==='early'});child.unref();
 if(process.argv[2]==='early')process.exit(7);
}
setInterval(()=>{},1000);
`,'utf8');
const modulePath=require.resolve('../dist/core/command');
fs.writeFileSync(ownerFixture,`
const cp=require('node:child_process'); const original=cp.spawn;
cp.spawn=(file,...args)=>{const child=original(file,...args);if(file.includes('command-host-'))process.send({hostPid:child.pid});return child;};
const {CommandSupervisor}=require(${JSON.stringify(modulePath)});
const host=new CommandSupervisor(process.argv[2]);
host.execute(process.argv[3],0,{info(){},warn(){},error(){}},undefined,{shell:'cmd',cwd:process.argv[2]}).then(async()=>{await host.dispose();process.exit(0);});
`,'utf8');
function command(mode,file){return `"${process.execPath}" "${fixture}" ${mode} "${file}"`;}
async function pids(file){return waitUntil(()=>{if(!fs.existsSync(file))return;const ids=fs.readFileSync(file,'utf8').trim().split(/\s+/).map(Number);if(ids.length>=2){live.push(...ids);return ids;}},'后代进程启动');}
(async()=>{
 const file=path.join(check.root,'cancel.txt');const controller=new AbortController();
 const pending=supervisor.execute(command('parent',file),0,log,controller.signal,{shell:'cmd',cwd:paths.dataDir});
 const ids=await pids(file);controller.abort();await pending;await waitUntil(()=>ids.every(pid=>!isAlive(pid)),'取消清理整棵树');
 const earlyFile=path.join(check.root,'early.txt');const started=performance.now();
 const timeout=supervisor.execute(command('early',earlyFile),2,log,undefined,{shell:'cmd',cwd:paths.dataDir});
 const earlyIds=await pids(earlyFile);const result=await timeout;
 assert.equal(result.timedOut,true);assert.equal(result.code,7,'根 Shell 已退出仍保留其退出码');assert.ok(performance.now()-started>=1800);
 await waitUntil(()=>earlyIds.every(pid=>!isAlive(pid)),'根退出后仍清理后台子进程');
 for(const kill of ['owner','host']){
   const childFile=path.join(check.root,kill+'.txt');
   const owner=fork(ownerFixture,[paths.dataDir,command('parent',childFile)],{windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});owners.push(owner);
   let hostPid;owner.on('message',message=>{hostPid=message.hostPid;});
   const tree=await pids(childFile);await waitUntil(()=>hostPid,'宿主启动');live.push(hostPid);
   process.kill(kill==='owner'?owner.pid:hostPid);
   await waitUntil(()=>tree.every(pid=>!isAlive(pid))&&!isAlive(hostPid),'单独终止 '+kill+' 后系统清理 Job',8000);
   await waitUntil(()=>owner.exitCode!==null,'测试所有者退出');
 }
 const ps=await supervisor.execute("Write-Output '中文多行';\nWrite-Output '第二行'",5,log,undefined,{shell:'powershell',cwd:paths.dataDir});
 assert.equal(ps.code,0);assert.match(ps.outputTail,/中文多行[\s\S]*第二行/);
 const cmd=await supervisor.execute('@echo off\necho 中文\nexit /b 7',5,log,undefined,{shell:'cmd',cwd:paths.dataDir});
 assert.equal(cmd.code,7);assert.match(cmd.outputTail,/中文/);
 const argumentFixture=path.join(check.root,'中文 空格参数.cjs');
 fs.writeFileSync(argumentFixture,'process.stdout.write(JSON.stringify(process.argv.slice(2)));','utf8');
 const quoted=`@echo off\n"${process.execPath}" "${argumentFixture}" /s /t 60 /c "WinTool 中文 参数"`;
 const argumentsResult=await supervisor.execute(quoted,5,log,undefined,{shell:'cmd',cwd:paths.dataDir});
 assert.equal(argumentsResult.code,0);assert.deepEqual(JSON.parse(argumentsResult.outputTail),['/s','/t','60','/c','WinTool 中文 参数']);
 const chained=await supervisor.execute(quoted+' && echo CHAIN_OK',5,log,undefined,{shell:'cmd',cwd:paths.dataDir});
 assert.equal(chained.code,0);assert.match(chained.outputTail,/CHAIN_OK/);
 console.log('通过：真实 Job 进程树、取消、Shell 提前结束、后台子进程超时、单独强杀主进程/宿主、根退出码和 CMD/PowerShell 中文多行。');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
 await supervisor.dispose();for(const owner of owners)if(owner.exitCode===null)owner.kill();
 for(const pid of live)if(isAlive(pid))process.kill(pid);check.cleanup();
});
