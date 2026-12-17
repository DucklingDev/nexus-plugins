import {useEffect,useState} from "react";
import {Editor} from "./Editor";
import {validLayout,type Catalog,type Library} from "./model";
import "./editor.css";

type Entry={value:unknown};
type Device=Catalog & {name?:string};
function isDevice(key:string, value:unknown):value is Device {
  const c=value as Device;
  return !!c && typeof c.device==="string" && key==="catalog-"+c.device &&
    ["mobile","desktop"].includes(c.platform) && (!c.name||typeof c.name==="string") &&
    [c.tools,c.commands].every(list=>Array.isArray(list)&&list.every(t=>t&&typeof t.id==="string"&&typeof t.title==="string"));
}

export function RibbonPanel({api}:{
  api:(path:string,init?:RequestInit)=>Promise<unknown>;

}){
  const [entries,set]=useState<Record<string,Entry>>({});
  const [selected,pick]=useState("");
  const [status,msg]=useState("正在读取设备…");
  const [tick,reload]=useState(0);
  const url="/layouts";
  useEffect(()=>{
    let live=true;
    set({});msg("正在读取设备…");
    api(url).then(data=>{if(live){set(data as Record<string,Entry>);msg("")}})
      .catch(e=>{if(live)msg("请从 Obsidian 重新打开网页。加载失败 "+String(e))});
    return ()=>{live=false};
  },[url,api,tick]);
  const devices:Device[]=[];
  const library:Library={};
  for(const [k,{value}] of Object.entries(entries)){
    if(isDevice(k,value))devices.push(value);
    else if(validLayout(value))library[k]=value;
  }
  const device=devices.find(d=>d.device===selected)??devices[0];
  return <div className="card" style={{maxWidth:840,margin:"0 auto"}}>
    <div className="card-header" style={{flexWrap:"wrap",gap:12}}>
      <div><h3 className="card-title">工具栏布局</h3>
        <p className="card-desc">选择设备，调整图标顺序、显示状态和快捷命令。</p></div>
      {!!device&&<select aria-label="设备" className="select" value={device.device} onChange={e=>pick(e.target.value)}>
        {devices.map(d=><option key={d.device} value={d.device}>{d.name||d.device} · {d.platform==="mobile"?"手机":"电脑"}</option>)}
      </select>}
      <button className="btn" onClick={()=>reload(tick+1)}>刷新</button>
    </div>
    <div style={{padding:"0 20px 20px"}}>
    {device?<Editor key={device.device} catalog={device} library={library} save={async(key,value)=>{
      const updated=await api(url,{method:"PUT",body:JSON.stringify({key,value,previous:entries[key]?.value??null})}) as Entry;
      set(prev=>({...prev,[key]:updated}));
    }}/>:<p>{status||"暂无设备。请在该仓库启用 Nexus Ribbon 并连接 Nexus Sync，完成一次同步后刷新。"}</p>}
    </div>
  </div>
}
