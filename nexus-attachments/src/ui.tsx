import {CachePanel} from "./cache-ui";
import {useState,useSyncExternalStore,useMemo,useEffect,useRef} from "react";
import {setIcon} from "obsidian";
import {types,naming,leaf,pretty,inside,eligible,type Asset,type Kind,type Move,type Rules} from "./core";
import {reversed} from "./moves";
import type {Manager} from "./manager";

const names:Record<Kind,string>={Images:"image",Audio:"music",Videos:"video",Documents:"file-text",Archives:"folder-archive",Others:"paperclip"};
const kinds=Object.keys(types) as Kind[];
function Icon({name}:{name:string}){
  const ref=useRef<HTMLSpanElement>(null);
  useEffect(()=>{if(ref.current)setIcon(ref.current,name)},[name]);
  return <span ref={ref} aria-hidden="true" className="nxa-icon"/>;
}
const text=(e:unknown)=>e instanceof Error?e.message:String(e);
const stamp=(n:number)=>new Date(n).toLocaleDateString();
function useManager(m:Manager){return useSyncExternalStore(m.subscribe,m.snapshot,m.snapshot)}
export function Settings({manager:m}:{manager:Manager}){
  useManager(m);
  const [root,setRoot]=useState(m.rules.root);
  const [excluded,exclude]=useState(m.rules.excluded.join("\n"));
  const [mode,choose]=useState(m.rules.mode);
  const [hidden,hide]=useState(!!m.rules.hideFolder);
  const [auto,toggle]=useState(m.rules.auto);
  const [message,msg]=useState("");
  const [pending,setPending]=useState(false);
  const [changed,mark]=useState(false);
  useEffect(()=>{
    if(!changed){setRoot(m.rules.root);exclude(m.rules.excluded.join("\n"));choose(m.rules.mode);toggle(m.rules.auto);hide(!!m.rules.hideFolder)}
  },[m.rules,changed]);
  return <div className="nxa"><section className="nxa-settings" onChange={()=>{mark(true);msg("")}}>
    <h3>附件规则</h3>
    <p>{m.linked?"规则通过 Nexus Sync 共享，保存后应用于同一仓库的设备。":"当前规则保存在本机。连接 Nexus Sync 后可共享规则。"}</p>
    <label>附件根目录<input value={root} onChange={e=>setRoot(e.target.value)}/></label>
    <small>按类型创建子目录，例如 {root}/Images、{root}/Documents。</small>
    <label>文件命名<select value={mode} onChange={e=>choose(e.target.value as Rules["mode"])}>
      {Object.entries(naming).map(([k,v])=><option key={k} value={k}>{v}</option>)}
    </select></label>
    <small>按笔记命名时优先使用来源笔记，历史附件取排序后的首个引用。无引用则保留原名。</small>
    <label>排除目录<textarea rows={3} placeholder={"每行一个仓库相对路径"} value={excluded} onChange={e=>exclude(e.target.value)}/></label>
    <label className="nxa-line"><input type="checkbox" checked={auto} onChange={e=>toggle(e.target.checked)}/>自动归档新导入的附件</label>
    <small>仅接管 Obsidian 的附件导入流程。已存在的附件和同步下载的文件不会自动搬移。</small>
    <label className="nxa-line"><input type="checkbox" checked={hidden} onChange={e=>hide(e.target.checked)}/>在文件列表中隐藏附件目录</label>
    <small>只隐藏当前附件根目录。文件仍可通过链接和附件管理打开。</small>
    <button className="mod-cta" disabled={pending||m.busy} onClick={async()=>{
      setPending(true);
      try{
        await m.save({root:root.trim(),mode,auto,hideFolder:hidden,excluded:excluded.split("\n").map(s=>s.trim()).filter(Boolean)});
        mark(false);msg("规则已保存");
      }catch(e){msg(text(e))}finally{setPending(false)}
    }}>保存规则</button>
    <p role="status">{message}</p>
  </section></div>
}

type Preview={moves:Move[];undo:boolean;rules:Rules;refs:Map<string,string[]>};
type Filter="全部"|"待整理"|"未引用"|"重复"|"失效链接";
const total=(files:Asset[])=>files.reduce((n,a)=>n+a.size,0);
export function Dashboard({manager:m}:{manager:Manager}){
  const rev=useManager(m);
  const {files,broken}=useMemo(()=>m.scan(),[m,m.busy?-1:rev]);
  const [filter,tab]=useState<Filter>("全部");
  const [kind,category]=useState("");
  const [query,search]=useState("");
  const [order,sort]=useState("new");
  const [days,age]=useState(0);
  const [limit,more]=useState(60);
  const [detail,inspect]=useState("");
  const [message,msg]=useState("");
  const [cache,showCache]=useState(false);
  const [checking,showSettings]=useState(false);
  const [preview,review]=useState<Preview>();
  const [checked,select]=useState(new Set<string>());
  const [dups,setDups]=useState<{groups:string[][];skipped:number}>();
  const groups=new Map<string,number>();
  dups?.groups.forEach((g,i)=>g.forEach(path=>groups.set(path,i+1)));
  const pending=(a:Asset)=>!!eligible(a.path,m.rules)&&!inside(a.path,m.rules.root+"/"+a.kind);
  const counters:Record<Filter,number>={
    全部:files.length,待整理:files.filter(pending).length,未引用:files.filter(a=>!a.refs.length).length,
    重复:groups.size,失效链接:broken.length
  };
  const match=(s:string)=>s.toLowerCase().includes(query.toLowerCase().trim());
  const results=files.filter(a=>(!kind||a.kind===kind)&&match(a.path)&&(!days||a.mtime>=Date.now()-days*86400000)&&
    (filter==="全部"||filter==="待整理"&&pending(a)||filter==="未引用"&&!a.refs.length||filter==="重复"&&groups.has(a.path)));
  results.sort((a,b)=>filter==="重复"?groups.get(a.path)!-groups.get(b.path)!:order==="new"?b.mtime-a.mtime:order==="size"?b.size-a.size:a.path.localeCompare(b.path));
  const open=(path:string)=>{
    const file=m.app.vault.getFileByPath(path);
    if(file)void m.app.workspace.getLeaf("tab").openFile(file);
    else msg("文件已移动，请重新扫描");
  };
  const history=m.history[0];
  const prepare=(undo=false)=>{
    try{
      const moves=undo&&history?reversed(history.moves):m.preview(results.filter(a=>!checked.size||checked.has(a.path)));
      if(!moves.length){msg("所选范围没有需要移动的附件");return}
      msg("");review({moves,undo,rules:m.rules,refs:new Map(files.map(a=>[a.path,a.refs]))});
    }catch(e){msg(text(e))}
  };
  const scanDuplicates=async()=>{
    try{msg("");setDups(await m.findDuplicates(files))}catch(e){msg(text(e))}
  };
  const reset=()=>{more(60);select(new Set());inspect("");msg("")};
  if(cache)return <CachePanel manager={m} back={()=>showCache(false)}/>;
  if(checking)return <div className="nxa"><button onClick={()=>showSettings(false)}>← 返回附件管理</button><Settings manager={m}/></div>;
  if(preview)return <div className="nxa">
    <div className="nxa-head"><h2>{preview.undo?"撤销上次整理":"整理预览"}</h2><button disabled={m.busy} onClick={()=>{review(undefined);msg("")}}>返回</button></div>
    <p>将移动 {preview.moves.length} 个附件，涉及 {pretty(totalMoves(preview.moves))}。请先完成其他设备的同步，整理期间只在一台设备操作。</p>
    <p>Obsidian 会更新它能识别的内部链接。外部脚本、HTML 及第三方插件中的路径请单独核对。建议先备份仓库。</p>
    {!m.updatesLinks&&<div className="nxa-warn">请先开启 Obsidian 设置 → 文件与链接 → 自动更新内部链接，然后返回此页。</div>}
    <div className="nxa-bar"><button className="mod-cta" disabled={m.busy} onClick={async()=>{
      try{
        if(!preview.undo&&preview.rules!==m.rules)throw Error("规则已更改，请返回重新预览");
        await m.move(preview.moves,preview.undo);
        reset();review(undefined);setDups(undefined);msg("已移动 "+preview.moves.length+" 个附件");tab("全部");
      }catch(e){msg(text(e)+"。已完成的移动保留在操作记录中。")}
    }}>{m.busy?m.progress:preview.undo?"确认撤销":"确认整理"}</button><span role="status">{message}</span></div>
    {preview.moves.map(x=>{
      const links=preview.refs.get(x.from)??[];
      return <div className="nxa-path" key={x.from}>
        <div>{x.from}
          {links.length?<details>
            <summary>{links.length} 篇引用笔记</summary>
            {links.map(note=><button key={note} onClick={()=>open(note)}>{note}</button>)}
          </details>:<small>未找到引用笔记</small>}
        </div>
        <Icon name="arrow-right"/><strong>{x.to}</strong>
      </div>
    })}
  </div>;
  const bad=broken.filter(x=>match(x.source+" "+x.path));
  return <div className="nxa">
    <div className="nxa-head"><h2><Icon name="paperclip"/>附件管理</h2>
      <div className="nxa-actions">
        <button title="重新扫描" aria-label="重新扫描" onClick={()=>{reset();setDups(undefined);tab("全部");m.notify()}}><Icon name="refresh-cw"/></button>
        <button onClick={()=>showCache(true)}>缓存管理</button>
        <button onClick={()=>showSettings(true)}><Icon name="settings"/>设置</button>
        <button className="mod-cta" disabled={m.busy||filter==="失效链接"} onClick={()=>prepare()}><Icon name="folder-input"/>预览整理{checked.size?" · "+checked.size:""}</button>
      </div>
    </div>
    <div className="nxa-stat"><div><strong>{pretty(total(files))}</strong><small>{files.length} 个附件</small></div>
      <div className="nxa-meter"><div>{kinds.map(k=><i key={k} className={"nxa-"+k} style={{flex:total(files.filter(a=>a.kind===k))}}/>)}</div>
        <div>{kinds.map(k=>{const list=files.filter(a=>a.kind===k);return list.length?<span key={k} className={"nxa-"+k}>{types[k]} {pretty(total(list))}</span>:null})}</div>
      </div>
    </div>
    <div className="nxa-nav">{(Object.keys(counters) as Filter[]).map(f=><button key={f} aria-pressed={filter===f} onClick={()=>{tab(f);reset();if(f==="重复"&&!dups&&!m.busy)void scanDuplicates()}}>{f} <small>{f==="重复"&&!dups?"检测":counters[f]}</small></button>)}</div>
    <div className="nxa-filters">
      <input type="search" placeholder="搜索文件名或路径" value={query} onChange={e=>{search(e.target.value);reset()}}/>
      {filter!=="失效链接"&&<>
        <select aria-label="类型" value={kind} onChange={e=>{category(e.target.value);reset()}}><option value="">全部类型</option>{kinds.map(k=><option key={k} value={k}>{types[k]}</option>)}</select>
        <select aria-label="修改日期" value={days} onChange={e=>{age(+e.target.value);reset()}}><option value={0}>全部日期</option><option value={7}>近 7 天</option><option value={30}>近 30 天</option><option value={365}>近一年</option></select>
        {filter!=="重复"&&<select aria-label="排序" value={order} onChange={e=>sort(e.target.value)}><option value="new">最近修改</option><option value="size">从大到小</option><option value="name">名称排序</option></select>}
      </>}
    </div>
    <div className="nxa-head"><small>{filter==="失效链接"?bad.length+" 条链接":results.length+" 项 · "+pretty(total(results))}　{m.rules.auto?"自动归档":"手动整理"} · {m.rules.root}</small>
      {history&&<button disabled={m.busy} title={new Date(history.time).toLocaleString()} onClick={()=>prepare(true)}><Icon name="undo-2"/>撤销上次 · {history.moves.length}</button>}
    </div>
    {filter==="未引用"&&<p>未在 Obsidian 索引中找到引用。动态链接和部分第三方格式可能未被索引。</p>}
    {filter==="重复"&&<p>按 SHA-256 分组，仅标记，不删除。{dups?.skipped?"跳过 "+dups.skipped+" 个大附件。":""}<button disabled={m.busy} onClick={()=>void scanDuplicates()}>重新检测</button></p>}
    {(message||m.busy)&&<div role="status" className="nxa-warn">{m.progress||message}</div>}
    {filter==="失效链接"?bad.slice(0,limit).map(x=><div className="nxa-path" key={x.source+"|"+x.path}><button onClick={()=>open(x.source)}>{x.source}</button><Icon name="unlink"/>{x.path}</div>):
      results.slice(0,limit).map(a=><div key={a.path} className="nxa-entry">
        <div className="nxa-row">
          <input type="checkbox" aria-label={"选择 "+a.path} checked={checked.has(a.path)} onChange={()=>{const v=new Set(checked);if(v.has(a.path))v.delete(a.path);else v.add(a.path);select(v)}}/>
          <button className="nxa-file" onClick={()=>inspect(detail===a.path?"":a.path)} aria-expanded={detail===a.path}>
            {a.kind==="Images"&&!/\.svg$/i.test(a.path)?<img loading="lazy" alt="" src={m.app.vault.adapter.getResourcePath(a.path)}/>:<span className={"nxa-thumb nxa-"+a.kind}><Icon name={names[a.kind]}/></span>}
            <span><strong>{leaf(a.path)}</strong><small>{groups.has(a.path)?"组 "+groups.get(a.path)+" · ":""}{a.path.slice(0,-leaf(a.path).length)||"仓库根目录"}</small></span>
          </button>
          <small>{pretty(a.size)}</small><small className="nxa-date">{stamp(a.mtime)}</small>
          <button title="查看引用" onClick={()=>inspect(detail===a.path?"":a.path)}><Icon name="link"/>{a.refs.length}</button>
        </div>
        {detail===a.path&&<div className="nxa-detail">
          <button onClick={()=>open(a.path)}>打开附件</button>
          {a.refs.length?a.refs.map(s=><button key={s} onClick={()=>open(s)}>{s}</button>):<small>未找到引用笔记</small>}
        </div>}
      </div>)}
    {!(filter==="失效链接"?bad:results).length&&!m.busy&&<p className="nxa-empty">没有匹配的项目</p>}
    {(filter==="失效链接"?bad:results).length>limit&&<button onClick={()=>more(limit+60)}>显示更多</button>}
  </div>;
}
function totalMoves(moves:Move[]){return moves.reduce((sum,m)=>sum+m.size,0)}
