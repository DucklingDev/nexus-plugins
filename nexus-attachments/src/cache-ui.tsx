import {useEffect,useState} from "react";
import {modes,type CacheFile} from "./cache";
import {pretty} from "./core";
import type {Manager} from "./manager";

export function CachePanel({manager:m,back}:{manager:Manager;back:()=>void}){
  const [list,set]=useState<CacheFile[]>([]);
  const [query,search]=useState(""),[status,msg]=useState(""),[filter,tab]=useState("all");
  const [limit,more]=useState(60),[pending,busy]=useState(false);
  const [confirm,ask]=useState(false);
  useEffect(()=>{
    let active=true;
    m.cacheList().then(files=>{if(active)set(files)}).catch(e=>{if(active)msg(String(e))});
    return ()=>{active=false};
  },[m,m.revision,pending]);
  const run=async(fn:()=>Promise<string>)=>{
    busy(true);msg("正在处理…");ask(false);
    try{msg(await fn())}catch(e){msg(String(e))}finally{busy(false)}
  };
  const local=list.filter(f=>!f.deferred);
  const bytes=(a:CacheFile[])=>a.reduce((n,f)=>n+f.size,0);
  const rows=list.filter(f=>f.path.toLowerCase().includes(query.toLowerCase())&&
    (filter==="all"||(filter==="cloud"?f.deferred:filter==="pin"?m.pins.has(f.path):!f.deferred)));
  const targets=local.filter(f=>!m.pins.has(f.path)).map(f=>f.path);
  const release=(paths:string[])=>run(async()=>{
    const n=await m.release(paths);return "已释放 "+n+" 个，跳过 "+(paths.length-n)+" 个未通过校验或已固定的附件";
  });
  return <section className="nxa">
    <div className="nxa-head"><button onClick={back}>← 返回</button><h2>缓存管理</h2><span>{modes[m.policy.mode]}</span></div>
    {!m.cacheReady&&<p>需要连接 Nexus Sync 1.1.0 或更高版本。</p>}
    <p>已同步 {list.length} 个 · 本地 {pretty(bytes(local))} · 仅云端 {pretty(bytes(list)-bytes(local))}</p>
    <div className="nxa-bar">
      <input type="search" placeholder="搜索附件路径" value={query} onChange={e=>search(e.target.value)}/>
      <select value={filter} onChange={e=>tab(e.target.value)}><option value="all">全部</option><option value="cloud">仅云端</option><option value="local">已下载</option><option value="pin">已固定</option></select>
      {m.policy.mode!=="full"&&<button disabled={pending||!targets.length} onClick={()=>ask(true)}>释放本机空间</button>}
    </div>
    {confirm&&<div className="nxa-warn">将检查全部 {targets.length} 个未固定的本地附件，移除已核对云端版本的本地副本。离线时将无法打开。
      <button onClick={()=>ask(false)}>取消</button><button onClick={()=>void release(targets)}>确认释放</button></div>}
    <p role="status">{status}</p>
    {rows.slice(0,limit).map(f=><div className="nxa-cache-row" key={f.path}>
      <div>{f.path}<small>{pretty(f.size)} · {f.deferred?"仅云端":"本地可用"}</small></div>
      {f.deferred?<button disabled={pending} onClick={()=>void run(async()=>{await m.download(f.path);return "已下载 "+f.path})}>下载</button>:<>
        <button disabled={pending} onClick={()=>m.pin(f.path)}>{m.pins.has(f.path)?"取消固定":"固定"}</button>
        {m.policy.mode!=="full"&&!m.pins.has(f.path)&&<button disabled={pending} onClick={()=>void release([f.path])}>释放</button>}
      </>}
    </div>)}
    {rows.length>limit&&<button onClick={()=>more(limit+60)}>加载更多</button>}
  </section>;
}
