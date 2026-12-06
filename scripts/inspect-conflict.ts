// 只读：查询某日某场地与目标时段重叠的已有预约，输出其创建/修改相关时间字段，用于判断对手是零点前已有还是零点抢到。
// 用法：node scripts/inspect-conflict.ts [数据目录=data] [日期=2026-12-07] [场地=2] [开始=20:30] [结束=21:30]
// 安全：浏览器层拦截一切非 GET/HEAD/OPTIONS 请求（真实写请求必为 0）；不输出姓名、ownerId、主题、令牌或 Cookie。
// 需先关闭对应实例（同一 edge-profile 不能被两个浏览器同时打开），查完再用 .cmd 重新启动。
import {chromium} from 'playwright';
import {BOOKING_URL,ORIGIN,COURTS} from '../src/domain.ts';
import {resolve,join} from 'node:path';

const [dir='data',date='2026-12-07',court='2',start='20:30',end='21:30']=process.argv.slice(2);
const roomId=COURTS[court as keyof typeof COURTS]?.id;
if(!roomId)throw Error('未知场地：'+court);
const directory=resolve(import.meta.dirname,'..',dir);
const RELEASE=Date.parse(date+'T00:00:00+08:00')-86_400_000;

const context=await chromium.launchPersistentContext(join(directory,'edge-profile'),{channel:'msedge',headless:true,serviceWorkers:'block'});
let blocked=0;
await context.route('**/*',async route=>{
  if(['GET','HEAD','OPTIONS'].includes(route.request().method()))return route.fallback();
  blocked++;return route.abort('blockedbyclient');
});
try{
  const page=context.pages()[0]||await context.newPage();
  await page.goto(BOOKING_URL,{waitUntil:'domcontentloaded',timeout:30000});
  await page.waitForFunction(()=>!!(window as any).loginUser?.id,{},{timeout:15000}).catch(()=>{});
  const out=await page.evaluate(async({date,roomId,start,end,origin})=>{
    const w=window as any;
    if(location.origin!==origin||!w.loginUser?.id)return {error:'未登录或页面不在预约站点'};
    const csrf=document.cookie.split(';').map(c=>c.trim()).find(c=>c.startsWith('authenticityToken='));
    const headers:Record<string,string>={'accept':'application/json, text/plain, */*','x-hys-session':String(w.sessionId),'x-hys-platform':String(w.platform||'webapp').toLowerCase(),'x-lang':String(w.loginUser?.lang||'zh'),'x-authenticity-token':csrf?decodeURIComponent(csrf.slice('authenticityToken='.length)):'undefined'};
    const get=async(p:string)=>{const r=await fetch(p,{method:'GET',headers,credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)});return {status:r.status,body:await r.json().catch(()=>null)};};
    const timeKey=/time|date|creat|gmt|modif|updat|insert|stamp/i;
    const pick=(m:any)=>Object.fromEntries(Object.entries(m||{}).filter(([k,v])=>timeKey.test(k)&&(typeof v==='number'||typeof v==='string')));
    const hm=(s:string)=>String(s).slice(11,16);
    const q=new URLSearchParams({start:date,end:date,officeAreaId:'all',showJoinStatus:'true',roomType:'ROOM'});
    const day=await get('/api/v2.0/meeting-rooms/day-meetings?'+q);
    if(day.status!==200||!Array.isArray(day.body?.data))return {error:'列表读取失败 HTTP '+day.status};
    const meetings=day.body.data.flatMap((room:any)=>(room.meetings||[]).map((m:any)=>({...m,_room:m.roomId||room.id})))
      .filter((m:any)=>m._room===roomId&&String(m.beginTime).slice(0,10)===date&&hm(m.beginTime)<end&&hm(m.endTime)>start);
    const result=[];
    for(const m of meetings){
      const detail=await get('/api/v2.0/meetings/'+encodeURIComponent(m.id)).catch(()=>null);
      const d=detail?.body?.data;
      result.push({begin:m.beginTime,end:m.endTime,status:m.status,mine:String(m.ownerId)===String(w.loginUser.id),
        listKeys:Object.keys(m).filter(k=>k!=='_room'),listTimes:pick(m),
        detailHttp:detail?.status,detailKeys:d&&typeof d==='object'?Object.keys(d):[],detailTimes:pick(d)});
    }
    return {count:meetings.length,meetings:result};
  },{date,roomId,start,end,origin:ORIGIN});
  // 数值或日期字符串的时间字段，换算成相对放号（北京时间 D−1 00:00）的秒数
  const rel=(v:unknown)=>{const t=typeof v==='number'?v:Date.parse(String(v).replace(' ','T')+(/[zZ+]/.test(String(v))?'':'+08:00'));return Number.isFinite(t)&&t>1e12?((t-RELEASE)/1000).toFixed(3)+'s':undefined;};
  for(const m of (out as any).meetings||[])for(const k of ['listTimes','detailTimes'])for(const [f,v] of Object.entries(m[k]))m[k][f]={value:v,相对放号:rel(v)};
  console.log(JSON.stringify({date,court,target:start+'-'+end,releaseAt:new Date(RELEASE).toISOString(),...out,blockedWrites:blocked,bookingWrites:0},null,2));
}finally{await context.close();}
