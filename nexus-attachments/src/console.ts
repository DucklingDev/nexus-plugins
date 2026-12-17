import {renderPanel,renderDeviceSettings} from "./panel";
import {defaults, destination, naming, types, validRules, type Kind, type Rules} from "./core";

type Entry = {value:unknown;version:number};
type RemoteFile = {fileId:string;path:string;size:number;mtime:number;sha256:string;version:number};
declare const NexusConsole:{
  list():Promise<Record<string,Entry>>;
  context():Promise<{vault:string;theme:string;section?:"settings"|"panel";devices:{id:string;name:string;online?:boolean;platform?:string}[]}>;
  set(key:string,value:unknown,version:number):Promise<Entry>;
  listFiles?:()=>Promise<RemoteFile[]>;
  previewFile?:(path:string)=>Promise<unknown>;
  deleteFile?:(path:string)=>Promise<unknown>;
  onChange(fn:()=>void):void;
};
const el=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!;
const folder=el<HTMLInputElement>("#folder"),auto=el<HTMLInputElement>("#auto");
const mode=el<HTMLSelectElement>("#mode"), excluded=el<HTMLTextAreaElement>("textarea");
const hide=el<HTMLInputElement>("#hide");
const fields=el<HTMLFieldSetElement>("fieldset"),save=el<HTMLButtonElement>("#save");
const reload=el<HTMLButtonElement>("#reload"),warning=el("#warning"),toast=el("#toast");
for(const [key,name] of Object.entries(naming))mode.add(new Option(name,key));
let version=-1,dirty=false,saving=false,generation=0,timer=0,conflict=false;
function notify(message:string){
  toast.textContent=message;toast.hidden=false;
  clearTimeout(timer);timer=window.setTimeout(()=>toast.hidden=true,5000);
}
function draft():Rules{
  return {root:folder.value.trim(),auto:auto.checked,hideFolder:hide.checked,mode:mode.value as Rules["mode"],
    excluded:excluded.value.split("\n").map(line=>line.trim()).filter(Boolean)};
}
function preview(){
  const rules=draft();
  const box=el("#preview");
  box.replaceChildren();
  const valid=validRules(rules);
  save.disabled=!valid||!dirty||saving||conflict||version<0;
  if(conflict)warning.textContent="其他设备已修改规则。草稿已保留，点击重新读取会放弃草稿。";
  else warning.textContent=valid?"":"请填写仓库相对路径，避开隐藏目录、系统目录和特殊字符。";
  if(!valid)return;
  const extensions={Images:"jpg",Videos:"mp4",Audio:"mp3",Documents:"pdf",Archives:"zip",Others:"psd"};
  const now=Date.now();
  for(const kind of Object.keys(types) as Kind[]){
    const line=document.createElement("div"),path=document.createElement("code");
    line.textContent=types[kind];
    try{
      path.textContent=destination({path:"示例."+extensions[kind],kind,size:0,mtime:now,ctime:now,refs:["旅行笔记.md"]},rules,new Set(),()=>"a245b190");
    }catch{save.disabled=true;warning.textContent="目标路径过长，请缩短附件根目录。";return}
    line.append(path);box.append(line);
  }
}
async function read(reset=false){
  if(saving||reload.disabled)return;
  const id=++generation;
  if(reset)reload.disabled=fields.disabled=save.disabled=true;
  try{
    const ctx=await NexusConsole.context();
    if(id!==generation)return;
    document.documentElement.dataset.theme=ctx.theme;
    el("#vault").textContent=ctx.vault;
    const panel=ctx.section==="panel";
    el("#panel").hidden=!panel;
    el("main").hidden=panel;
    if(!ctx.vault)throw Error("请先选择仓库");
    const entries=await NexusConsole.list();
    const {rules}=entries;
    if(id!==generation)return;
    el("#panel-error").textContent="";
    if(panel){
      let vaultFiles:RemoteFile[]|undefined;
      if(NexusConsole.listFiles){
        try{vaultFiles=await NexusConsole.listFiles()}catch{/* fallback to summary unlinkedItems */}
      }
      if(id!==generation)return;
      renderPanel(entries,ctx.devices,{
        vaultFiles,
        previewFile:NexusConsole.previewFile?(p)=>void NexusConsole.previewFile!(p):undefined,
        deleteFile:NexusConsole.deleteFile?async(p)=>{
          await NexusConsole.deleteFile!(p);
          notify("已删除附件，将同步到所有设备");
          void read();
        }:undefined
      });
    }
    else renderDeviceSettings(entries,ctx.devices,async(key,value,base)=>{
      const result=await NexusConsole.set(key,value,base);
      notify("设备策略已保存，设备同步后生效");
      return result;
    });
    const next=rules?rules.value:defaults;
    if(!validRules(next))throw Error("无法识别已保存的规则，请检查插件版本。");
    if(dirty&&!reset){
      if(version!==(rules?.version??0)){conflict=true;preview()}
      return;
    }
    version=rules?.version??0;
    dirty=conflict=false;
    folder.value=next.root;auto.checked=next.auto;hide.checked=!!next.hideFolder;mode.value=next.mode;
    excluded.value=next.excluded.join("\n");
    fields.disabled=false;preview();
  }catch(error){if(id===generation){el("#panel-error").textContent=warning.textContent=String(error);save.disabled=true}}
  finally{if(reset){reload.disabled=false;fields.disabled=version<0;void read()}}
}
fields.oninput=()=>{dirty=true;preview()};
reload.onclick=()=>void read(true);
el<HTMLFormElement>("#rules-form").onsubmit=async event=>{
  event.preventDefault();
  if(save.disabled||fields.disabled)return;
  generation++;
  saving=save.disabled=fields.disabled=reload.disabled=true;
  try{
    const result=await NexusConsole.set("rules",draft(),version);
    version=result.version;dirty=false;
    notify("归档规则已保存");
  }catch(error){warning.textContent=String(error);save.disabled=false}
  finally{saving=fields.disabled=reload.disabled=false;void read()}
};
NexusConsole.onChange(()=>void read());
void read();
