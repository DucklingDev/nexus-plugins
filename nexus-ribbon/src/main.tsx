import {LocalEditor, type RibbonStorage} from "./bridge";
import {Plugin, PluginSettingTab, Modal, Menu, Notice, Platform, setIcon, getIcon, setTooltip} from "obsidian";
import {createRoot,type Root} from "react-dom/client";
import {Editor} from "./editor/Editor";
import {resolve,scopes,validLayout,type Library,type Catalog} from "./editor/model";

type Item={id:string;title:string;icon:string;hidden:boolean;buttonEl?:HTMLElement;callback?:(event:MouseEvent)=>void};
type Ribbon={items:Item[];serialize?:()=>{hiddenItems?:Record<string,boolean>};onChange:(save:boolean)=>void;makeRibbonItemButton?:(icon:string,title:string,cb:(e:MouseEvent)=>void)=>HTMLElement};
type SDK={
  storage:{list:(ns:string)=>Promise<{key:string;value:unknown}[]>;get:(ns:string,key:string)=>Promise<unknown>;set:(ns:string,key:string,value:unknown)=>Promise<void>};
  auth:{getDeviceId:()=>string};devices?:{getCurrentDeviceName:()=>string};
  events:{on:(name:string,fn:(event:{namespace:string})=>void)=>()=>void};
};
const ns="ribbon";
const prefix="nexus-ribbon:";
type Snapshot={item:Item;hidden:boolean;icon:string;title:string;color:string};
export default class NexusRibbon extends Plugin {
  private readonly browser = new LocalEditor();
  private ribbon?:Ribbon;
  private customLayout=false;
  private restoreSerializer?:()=>void;

  // Workspace saves must not make temporary groups or hidden flags permanent.
  private protectNativeLayout(r:Ribbon){
    const serialize=r.serialize;
    if(!serialize)return;
    const wrapped=()=>{
      const state=serialize.call(r);
      if(!this.customLayout||!state.hiddenItems)return state;
      const base=new Map(this.original.map(s=>[s.item.id,s.hidden]));
      for(const [id,hidden] of Object.entries(state.hiddenItems)){
        if(!id.startsWith(prefix+"extra:")&&!base.has(id))base.set(id,hidden);
      }
      return {...state,hiddenItems:Object.fromEntries(base)};
    };
    r.serialize=wrapped;
    this.restoreSerializer=()=>{if(r.serialize===wrapped)r.serialize=serialize};
  }
  private original:Snapshot[]=[];
  private sdk?:SDK;
  private off?:()=>void;
  private lib:Library={};
  private catalog?:Catalog;
  private signature="";
  private stopped=false;
  private running=false;
  private again=false;
  private views=new Map<HTMLElement,Root>();
  private localKey="";
  private commands(){
    return (this.app as unknown as {commands?:{
      listCommands:()=>{id:string;name:string}[];executeCommandById:(id:string)=>boolean
    }}).commands;
  }
  onload(){
    this.localKey="nexus-ribbon:"+this.app.vault.getName();
    const open=()=>{
      const modal=new Modal(this.app);
      modal.titleEl.setText("工具栏管理");
      modal.onOpen=()=>this.mount(modal.contentEl);
      modal.onClose=()=>this.unmount(modal.contentEl);
      modal.open();
    };
    if(Platform.isDesktopApp){
      this.addCommand({id:"web",name:"打开网页管理",callback:()=>void this.openBrowser()});
      this.addCommand({id:"close-web",name:"关闭网页管理",callback:()=>this.browser.stop()});
    }
    this.addCommand({id:"manage",name:"管理工具栏",callback:open});
    this.addCommand({id:"launch",name:"打开快捷菜单",callback:()=>this.launch()});
    this.addRibbonIcon("panel-left","Nexus Ribbon",()=>this.launch());
    const plugin=this;
    this.addSettingTab(new class extends PluginSettingTab {
      display(){plugin.mount(this.containerEl)}
      hide(){plugin.unmount(this.containerEl)}
    }(this.app,this));
    this.app.workspace.onLayoutReady(()=>{
      if(this.stopped)return;
      const r=this.app.workspace.leftRibbon as unknown as Ribbon;
      if(!Array.isArray(r?.items)||typeof r.onChange!=="function"){
        new Notice("Nexus Ribbon 无法识别此版本的工具栏，未修改原布局");return;
      }
      this.ribbon=r;
      this.protectNativeLayout(r);
      void this.refresh();
      this.registerInterval(window.setInterval(()=>void this.refresh(),10000));
      this.registerDomEvent(document,"visibilitychange",()=>{if(!document.hidden)void this.refresh()});
    });
  }
  private async openBrowser(){
    const c=this.catalog;
    if(!c){new Notice("工具栏尚未就绪");return}
    const sdk=this.sdk;
    const local=(key:string)=>JSON.parse(localStorage.getItem(this.localKey+":"+key)??"null");
    const storage:RibbonStorage={
      list:async()=>{
        const entries=sdk?await sdk.storage.list(ns):scopes(c).map(key=>({key,value:local(key)}));
        return [...entries,{key:"catalog-"+c.device,value:this.catalog}];
      },
      get:async key=>sdk?sdk.storage.get(ns,key):local(key),
      set:async (key,value)=>{
        if(this.stopped||sdk!==this.sdk)throw Error("同步状态已更改，请重新打开网页");
        if(sdk)await sdk.storage.set(ns,key,value);
        else localStorage.setItem(this.localKey+":"+key,JSON.stringify(value));
        await this.refresh();
      }
    };
    try{
      const url=await this.browser.start(storage);
      window.open(url,"_blank","noopener,noreferrer");
    }catch(e){
      console.warn("Nexus Ribbon browser",e);
      new Notice("本机网页无法启动，请使用插件设置。");
    }
  }

  private mount(el:HTMLElement){
    this.unmount(el);el.empty();
    this.views.set(el,createRoot(el));this.render();
  }
  private unmount(el:HTMLElement){this.views.get(el)?.unmount();this.views.delete(el)}
  private render(){
    const c=this.catalog;
    for(const root of this.views.values()) root.render(c?<div>
      <p>{this.sdk?"Nexus Sync · "+(c.name||c.device):"仅本机保存 · 连接 Nexus Sync 可同步其他设备"}</p>
      {Platform.isDesktopApp&&<button onClick={()=>void this.openBrowser()}>打开网页管理</button>}
      <Editor key={c.device} catalog={c} library={this.lib} save={async (key,value)=>{
        if(!validLayout(value))throw Error("布局格式错误");
        if(this.sdk)await this.sdk.storage.set(ns,key,value);
        else localStorage.setItem(this.localKey+":"+key,JSON.stringify(value));
        this.signature="";await this.refresh();
      }}/>
    </div>:<p>工具栏尚未就绪或当前版本不兼容。</p>);
  }
  private launch(){
    const menu=new Menu();
    const manage=()=>{this.commands()?.executeCommandById("nexus-ribbon:manage")};
    let hasLauncher=false;
    for(const item of this.ribbon?.items??[]){
      if(item.hidden||!item.buttonEl)continue;
      if(item.id===prefix+"Nexus Ribbon"){
        if(!Platform.isMobile)continue;
        // Clicking our own button here would reopen the same menu.
        menu.addItem(m=>m.setTitle(item.title).setIcon(item.icon).onClick(manage));
        hasLauncher=true;
      }else{
        menu.addItem(m=>m.setTitle(item.title).setIcon(item.icon).onClick(()=>item.buttonEl?.click()));
      }
    }
    if(Platform.isDesktopApp||!hasLauncher)menu.addSeparator();
    if(Platform.isDesktopApp)menu.addItem(m=>m.setTitle("打开网页管理").setIcon("globe").onClick(()=>void this.openBrowser()));
    if(!hasLauncher)menu.addItem(m=>m.setTitle("管理工具栏").setIcon("settings").onClick(manage));
    menu.showAtPosition({x:20,y:80});
  }
  private async refresh(){
    const r=this.ribbon;
    if(!r||this.stopped)return;
    if(this.running){this.again=true;return}
    this.running=true;
    try{
      const runtime=(window as unknown as {__NEXUS_SDK__?:SDK}).__NEXUS_SDK__;
      const id=runtime?.auth.getDeviceId();
      const sdk=id?runtime:undefined;
      if(sdk!==this.sdk){
        this.browser.stop();this.off?.();this.sdk=sdk;this.signature="";
        this.off=sdk?.events.on("storage:changed",e=>{if(e.namespace===ns)void this.refresh()});
      }
      const device=id||"local";
      // Keep our launcher editable. Only generated groups and shortcuts
      // must be excluded to avoid duplicating them on the next refresh.
      const native=r.items.filter(i=>!i.id.startsWith(prefix+"extra:")&&i.buttonEl);
      if(!this.customLayout)this.original=[];
      this.original=this.original.filter(s=>native.includes(s.item));
      for(const item of native) if(!this.original.some(s=>s.item===item))
        this.original.push({item,hidden:item.hidden,icon:item.icon,title:item.title,color:item.buttonEl!.style.color});
      const c:Catalog={
        device,name:sdk?.devices?.getCurrentDeviceName()||device,platform:Platform.isMobile?"mobile":"desktop",
        tools:this.original.map(({item,hidden,icon,title})=>({id:item.id,hidden,icon,title})),
        commands:(this.commands()?.listCommands?.()??[]).map(x=>({id:x.id,title:x.name,icon:"zap"}))
      };
      const lib:Library={};
      await Promise.all(scopes(c).map(async key=>{
        const value=sdk?await sdk.storage.get(ns,key):JSON.parse(localStorage.getItem(this.localKey+":"+key)??"null");
        if(validLayout(value))lib[key]=value;
      }));
      if(this.stopped)return;
      const signature=JSON.stringify([c,lib]);
      if(signature===this.signature)return;
      if(sdk&&JSON.stringify(this.catalog)!==JSON.stringify(c)){
        const key="catalog-"+device;
        if(JSON.stringify(await sdk.storage.get(ns,key))!==JSON.stringify(c))await sdk.storage.set(ns,key,c);
      }
      if(this.stopped)return;
      this.catalog=c;this.lib=lib;this.apply(c);this.signature=signature;this.render();
    }catch(e){console.warn("Nexus Ribbon",e)}
    finally{this.running=false;if(this.again){this.again=false;void this.refresh()}}
  }
  private restore(){
    const r=this.ribbon;if(!r)return;
    const rest=r.items.filter(i=>!i.id.startsWith(prefix+"extra:")&&!this.original.some(s=>s.item===i));
    const restored:Item[]=[];
    for(const {item,hidden,icon,title,color} of this.original){
      if(!r.items.includes(item))continue;
      restored.push(item);
      if(item.buttonEl){
        if(item.icon!==icon)setIcon(item.buttonEl,icon);
        if(item.title!==title)setTooltip(item.buttonEl,title);
        item.buttonEl.style.color=color;
        item.buttonEl.classList?.remove("nxr-divider");
      }
      Object.assign(item,{hidden,icon,title});
    }
    r.items.splice(0,r.items.length,...restored,...rest);
  }
  private apply(c:Catalog){
    const r=this.ribbon!;this.restore();
    const {active,rows}=resolve(c,this.lib);
    this.customLayout=!!active;
    if(!active){r.onChange(false);return}
    const ordered:Item[]=[];
    const groups=new Map<string,Item[]>();
    const extra=(id:string,icon:string,title:string,callback:(e:MouseEvent)=>void):Item|undefined=>{
      const buttonEl=r.makeRibbonItemButton?.(icon,title,callback);
      if(buttonEl)return {id:prefix+"extra:"+id,icon,title,callback,buttonEl,hidden:false};
    };
    for(const row of rows){
      const cmd=c.commands.find(t=>t.id===row.command);
      const item=cmd?extra(row.id,"zap",cmd.title,()=>{this.commands()?.executeCommandById(cmd.id)}):
        this.original.find(s=>s.item.id===row.id)?.item;
      if(!item?.buttonEl)continue;
      if(row.label){
        item.title=cmd ? row.label+" · "+cmd.title : row.label;
        setTooltip(item.buttonEl,item.title);
      }
      if(row.icon&&getIcon(row.icon)){item.icon=row.icon;setIcon(item.buttonEl,row.icon)}
      if(row.color)item.buttonEl.style.color=row.color;
      item.hidden=row.hidden;
      if(row.divider)item.buttonEl.classList.add("nxr-divider");
      if(row.group&&!row.hidden&&r.makeRibbonItemButton){
        const name=row.group;
        if(!groups.has(name)){
          const members:Item[]=[];groups.set(name,members);
          const group=extra("group:"+name,"folder",name,event=>{
            const menu=new Menu();
            for(const m of members)menu.addItem(x=>x.setTitle(m.title).setIcon(m.icon).onClick(()=>m.buttonEl?.click()));
            menu.showAtMouseEvent(event);
          });
          if(group){if(row.divider)group.buttonEl?.classList.add("nxr-divider");ordered.push(group)}
        }
        groups.get(name)!.push(item);item.hidden=true;
      }
      ordered.push(item);
    }
    const rest=r.items.filter(i=>!ordered.includes(i));
    r.items.splice(0,r.items.length,...ordered,...rest);r.onChange(false);
  }
  onunload(){
    this.stopped=true;this.browser.stop();this.off?.();
    for(const el of this.views.keys())this.unmount(el);
    this.restoreSerializer?.();
    if(this.customLayout){this.restore();this.ribbon?.onChange(false)}
    this.customLayout=false;
  }
}
