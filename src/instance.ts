import {mkdirSync,openSync,readFileSync,writeFileSync,closeSync,unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';

export interface ProcessInfo {name:string;createdAt:number|null;}
// 输出格式为“进程名|创建时间毫秒”；其他内容一律视为查询失败。
export function parseProcessInfo(text:string):ProcessInfo|undefined{
  const m=/^([^|\r\n]+)\|(\d*)$/.exec(text.trim());
  return m?{name:m[1],createdAt:m[2]?Number(m[2]):null}:undefined;
}
// 只在锁内编号有进程存活时调用；-NoProfile 避免加载用户配置。查询失败返回 undefined，由调用方保守处理。
export function inspectProcess(pid:number):ProcessInfo|undefined{
  if(process.platform!=='win32')return undefined;
  const script=`$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';if($p){$t='';if($p.CreationDate){$t=([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()};[Console]::Out.Write($p.Name+'|'+$t)}`;
  const exe=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const r=spawnSync(exe,['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:15_000,windowsHide:true});
  return r.status===0?parseProcessInfo(r.stdout):undefined;
}
// 1.2.31：Windows 会把旧实例的进程编号分给别的程序。只有能确认“不是 node”或“创建时间晚于锁记录”才算编号被复用；
// 真正的实例必然先创建进程、后写锁。不用端口判断：正在退出的实例已停止监听，但可能仍有提交在途。
function reused(info:ProcessInfo|undefined,lockedAt:number):boolean{
  if(!info)return false;
  if(!/^node(\.exe)?$/i.test(info.name))return true;
  return info.createdAt!==null&&info.createdAt>lockedAt+5_000;
}
export function acquireInstance(directory:string,url='控制页',inspect:(pid:number)=>ProcessInfo|undefined=inspectProcess):()=>void {
  mkdirSync(directory,{recursive:true});const path=join(directory,'instance.json');
  const acquire=():number=>openSync(path,'wx');let fd:number;
  try{fd=acquire();}
  catch(e){
    if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
    let text='',old:any;try{text=readFileSync(path,'utf8');old=JSON.parse(text);}catch{throw Error(`启动锁文件不完整。请先关闭所有本程序，再检查 ${path}`);}
    if(!Number.isInteger(old.pid)||old.pid<1)throw Error(`启动锁文件无效，请保留数据目录并检查 ${path}`);
    let alive=true;try{process.kill(old.pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')alive=false;}
    const running=()=>Error(`预约程序已经运行，请打开 ${url}\n如果控制页打不开，请把本窗口内容发给维护者（锁文件 ${path}，进程编号 ${old.pid}）。`);
    if(alive&&!reused(inspect(old.pid),Date.parse(old.startedAt)))throw running();
    // 查询身份可能耗时数秒：期间若另一次启动已换锁，不能删掉对方的锁。
    let current='';try{current=readFileSync(path,'utf8');}catch{throw running();}
    if(current!==text)throw running();
    unlinkSync(path);fd=acquire();
  }
  writeFileSync(fd,JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));closeSync(fd);
  let released=false;return ()=>{if(released)return;released=true;try{if(JSON.parse(readFileSync(path,'utf8')).pid===process.pid)unlinkSync(path);}catch{}};
}
