import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {acquireInstance,inspectProcess,parseProcessInfo} from '../src/instance.ts';
import type {ProcessInfo} from '../src/instance.ts';
test('第二个实例必须在读取和恢复任务文件前被拒绝',async()=>{
  const base=join(import.meta.dirname,'../test-results');await mkdir(base,{recursive:true});const dir=await mkdtemp(join(base,'lock-'));
  try{const release=acquireInstance(dir);assert.throws(()=>acquireInstance(dir),/运行/);release();const release2=acquireInstance(dir);release2();}
  finally{await rm(dir,{recursive:true,force:true});}
});

test('不同数据目录可以各启动一个实例（双账号），同目录仍互斥',async()=>{
  const base=join(import.meta.dirname,'../test-results');await mkdir(base,{recursive:true});
  const dirA=await mkdtemp(join(base,'lock-a-')),dirB=await mkdtemp(join(base,'lock-b-'));
  try{
    const releaseA=acquireInstance(dirA),releaseB=acquireInstance(dirB);
    assert.throws(()=>acquireInstance(dirA),/运行/);
    releaseA();releaseB();
    const againA=acquireInstance(dirA),againB=acquireInstance(dirB);againA();againB();
  }finally{await rm(dirA,{recursive:true,force:true});await rm(dirB,{recursive:true,force:true});}
});

// 锁里写本测试进程的编号，保证“该编号有进程存活”；身份由注入的查询结果决定。
const startedAt='2026-12-06T14:02:52.329Z',started=Date.parse(startedAt),url='http://127.0.0.1:38322';
async function withLock(fn:(dir:string,path:string)=>Promise<void>){
  const base=join(import.meta.dirname,'../test-results');await mkdir(base,{recursive:true});const dir=await mkdtemp(join(base,'lock-pid-'));
  const path=join(dir,'instance.json');await writeFile(path,JSON.stringify({pid:process.pid,startedAt}));
  try{await fn(dir,path);}finally{await rm(dir,{recursive:true,force:true});}
}
const stale:[string,ProcessInfo][]=[
  ['系统进程（12-08 真实故障）',{name:'SearchFilterHost.exe',createdAt:Date.parse('2026-12-08T04:57:55Z')}],
  ['查不到创建时间的非 node 进程',{name:'svchost.exe',createdAt:null}],
  ['之后才启动的其他 node 程序',{name:'node.exe',createdAt:started+60_000}]
];
for(const [label,info] of stale)test(`1.2.31 锁内编号已被复用时自动恢复启动：${label}`,()=>withLock(async(dir,path)=>{
  const release=acquireInstance(dir,url,()=>info);
  assert.notEqual(JSON.parse(await readFile(path,'utf8')).startedAt,startedAt,'应写入新的启动锁');release();
}));
const held:[string,ProcessInfo|undefined][]=[
  ['原实例仍在运行',{name:'node.exe',createdAt:started-800}],
  ['node 进程但创建时间未知',{name:'node.exe',createdAt:null}],
  ['身份查询失败',undefined]
];
for(const [label,info] of held)test(`1.2.31 不能确认编号被复用时仍拒绝启动并保留锁：${label}`,()=>withLock(async(dir,path)=>{
  assert.throws(()=>acquireInstance(dir,url,()=>info),(e:Error)=>/运行/.test(e.message)&&e.message.includes(url)&&!e.message.includes('38321'));
  assert.equal(JSON.parse(await readFile(path,'utf8')).startedAt,startedAt);
}));
test('1.2.31 身份查询期间另一次启动已换锁时，不得删除对方的锁',()=>withLock(async(dir,path)=>{
  const other=JSON.stringify({pid:process.pid,startedAt:'2026-12-08T09:00:00.000Z'});
  assert.throws(()=>acquireInstance(dir,url,()=>{writeFileSync(path,other);return {name:'svchost.exe',createdAt:null};}),/运行/);
  assert.equal(await readFile(path,'utf8'),other);
}));
test('1.2.31 进程查询输出解析：正常、缺创建时间、空或异常输出',()=>{
  assert.deepEqual(parseProcessInfo('node.exe|1796565772329\r\n'),{name:'node.exe',createdAt:1796565772329});
  assert.deepEqual(parseProcessInfo('System|\r\n'),{name:'System',createdAt:null});
  for(const bad of ['','\r\n','|123','error text'])assert.equal(parseProcessInfo(bad),undefined);
});
// 沙箱禁止子进程（spawn EPERM）时跳过；正式电脑上验证真实 PowerShell 查询。
const canInspect=process.platform==='win32'&&!spawnSync(process.execPath,['-v']).error;
test('1.2.31 Windows 能查到本进程的名称与创建时间',{skip:!canInspect},()=>{
  const info=inspectProcess(process.pid);assert.match(info?.name??'',/^node(\.exe)?$/i);
  assert.ok(Math.abs((info?.createdAt??0)-(Date.now()-process.uptime()*1000))<5_000,`创建时间偏差过大：${info?.createdAt}`);
});
