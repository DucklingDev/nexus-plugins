import {useState} from "react";
import {resolve, scopes, type Catalog,type Library,type Row,type Layout} from "./model";

export function Editor({catalog:c, library, save}:{catalog:Catalog;library:Library;save:(scope:string,value:Layout)=>Promise<void>}) {
  const keys=scopes(c);
  const [scope,choose]=useState(keys[2]!);
  const [draft,set]=useState<Row[]|null>(null);
  const [status,msg]=useState("");
  const [busy,lock]=useState(false);
  const [expanded,expand]=useState("");
  const [query,search]=useState("");
  const names=["全局",c.platform==="mobile"?"手机端":"电脑端","此设备"];
  const {active,rows:current}=resolve(c,library,scope);
  const rows=draft??current;
  const change=(v:Row[])=>{set(v);msg("")};
  const patch=(i:number,v:Partial<Row>)=>change(rows.map((r,n)=>n===i?{...r,...v}:r));
  const move=(i:number,j:number)=>{
    if(i<0||j<0||i>=rows.length||j>=rows.length||i===j)return;
    const copy=rows.slice();copy.splice(j,0,...copy.splice(i,1));change(copy);
  };
  async function commit(reset=false){
    if(reset&&!window.confirm("清除此层布局并恢复继承？"))return;
    lock(true);
    try{await save(scope,{rows:reset?[]:rows});set(null);msg("布局已保存")}
    catch(e){msg(String(e))}
    finally{lock(false)}
  }
  const effective=resolve(c,library).active;
  return <div className="nxr">
    <div className="nxr-tabs">{keys.map((k,i)=><button key={k} disabled={busy} aria-pressed={k===scope}
      onClick={()=>{if(k!==scope&&(!draft||confirm("放弃未保存的修改？"))){choose(k);set(null);msg("")}}}>{names[i]}</button>)}</div>
    <p>当前设备使用{effective?names[keys.indexOf(effective)]:"原生"}布局。{active===scope?"此层已独立配置。":"保存将创建独立布局。"} 设备优先于平台，平台优先于全局。</p>
    <div className="nxr-bar"><button disabled={busy||!library[scope]?.rows.length} onClick={()=>void commit(true)}>恢复继承</button>
      <span role="status">{status||(draft?"未保存":"")}</span>
      <button className="nxr-save" disabled={busy||!draft} onClick={()=>void commit()}>保存布局</button></div>
    <p>勾选显示，点名称编辑外观。填写相同的分组名称可将多个按钮收进一个菜单。</p>
    <fieldset disabled={busy}>
    {rows.map((r,i)=>{
      const tool=r.command?c.commands.find(t=>t.id===r.command):c.tools.find(t=>t.id===r.id);
      return <div className={r.divider?"nxr-item nxr-divider":"nxr-item"} key={r.id}
        onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();move(rows.findIndex(x=>x.id===e.dataTransfer.getData("text/nexus-ribbon")),i)}}>
        <div className="nxr-row">
          <span draggable onDragStart={e=>e.dataTransfer.setData("text/nexus-ribbon",r.id)}>⠿</span>
          <button className="nxr-name" aria-expanded={expanded===r.id} style={{color:r.color||undefined}} onClick={()=>expand(expanded===r.id?"":r.id)}>
            {r.label||tool?.title||r.id}{!tool?" · 未安装":""}{r.group?" · "+r.group:""}</button>
          <button aria-label="上移" disabled={!i} onClick={()=>move(i,i-1)}>↑</button>
          <button aria-label="下移" disabled={i===rows.length-1} onClick={()=>move(i,i+1)}>↓</button>
          <input type="checkbox" aria-label="显示" checked={!r.hidden} onChange={()=>patch(i,{hidden:!r.hidden})}/>
        </div>
        {expanded===r.id&&<div className="nxr-extra">
          <input placeholder={tool?.title||"名称"} aria-label="名称" value={r.label??""} onChange={e=>patch(i,{label:e.target.value})}/>
          <input placeholder={tool?.icon||"Lucide 图标名"} aria-label="图标" value={r.icon??""} onChange={e=>patch(i,{icon:e.target.value})}/>
          <input placeholder="分组名称" aria-label="分组" value={r.group??""} onChange={e=>patch(i,{group:e.target.value})}/>
          <input type="color" aria-label="颜色" value={r.color||"#777777"} onChange={e=>patch(i,{color:e.target.value})}/>
          <label><input type="checkbox" checked={!!r.divider} onChange={()=>patch(i,{divider:!r.divider})}/> 上方分隔线</label>
          <button onClick={()=>patch(i,{label:"",icon:"",color:"",group:"",divider:false})}>还原外观</button>
          {r.command&&<button onClick={()=>change(rows.filter(x=>x!==r))}>移除快捷命令</button>}
        </div>}
      </div>
    })}
    <input className="nxr-query" type="search" placeholder="搜索并添加 Obsidian 命令…" value={query} onChange={e=>search(e.target.value)}/>
    {query&&c.commands.filter(t=>t.title.toLowerCase().includes(query.toLowerCase())&&!rows.some(r=>r.command===t.id)).slice(0,20).map(t=>
      <button key={t.id} onClick={()=>{change([...rows,{id:"shortcut:"+t.id,command:t.id,hidden:false}]);search("")}}>＋ {t.title}</button>)}
    </fieldset>
  </div>
}
