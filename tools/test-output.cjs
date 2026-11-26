const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const iconv=require('iconv-lite');
const {createTestEnvironment}=require('./test-helpers.cjs');
const check=createTestEnvironment('output-check');
const {ensureDirs,paths}=require('../dist/core/paths');
const {Logger}=require('../dist/core/logger');
const {OutputBuffer,CommandSupervisor}=require('../dist/core/command');
ensureDirs();const log=new Logger('output-check');const supervisor=new CommandSupervisor(paths.dataDir);
const text='关机调用失败：中文输出可以正常读取。';
(async()=>{
 const native=await supervisor.execute('shutdown /?',5,log);assert.ok(native.outputTail.includes('shutdown'));assert.equal(native.outputTail.includes('\uFFFD'),false);
 const page=spawnSync('cmd.exe',['/d','/c','chcp'],{windowsHide:true}).stdout.toString('ascii').match(/\b\d+\b/)[0];
 for(const encoding of ['utf8','cp'+page,'utf16le']){
   const output=new OutputBuffer();const bytes=iconv.encode(text,encoding,encoding==='utf16le'?{addBOM:true}:undefined);
   for(const byte of bytes)output.capture(Buffer.from([byte]));assert.equal(await output.read(log),text);
 }
 const output=new OutputBuffer();output.capture(Buffer.from('中'.repeat(10000)+'最后一行错误中文','utf8'));
 assert.ok((await output.read(log)).endsWith('最后一行错误中文'));assert.equal((await output.read(log)).includes('\uFFFD'),false);
 log.error(text);assert.ok(fs.readFileSync(path.join(paths.logDir,fs.readdirSync(paths.logDir)[0]),'utf8').includes(text));
 console.log('通过：系统帮助编码、跨字节 UTF-8/代码页/UTF-16、环形尾部和 UTF-8 日志。');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{await supervisor.dispose();check.cleanup();});
