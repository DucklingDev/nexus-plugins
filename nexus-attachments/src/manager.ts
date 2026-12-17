import {App, type TFile, Platform, Notice} from "obsidian";
import {summarize,defaults,validRules,plan,references,eligible,leaf,destination,fold,duplicates,classify,safePath,inside,
  type Rules,type Asset,type Batch,type Move} from "./core";
import {execute,reversed,type Port} from "./moves";

import {initial,validPolicy,resolveAsset,eviction,type CacheAPI,type CacheFile,type Policy} from "./cache";
type SDK={
  fileCache?:CacheAPI;
  sync?:{getConnectionState:()=>string};
  auth:{getDeviceId:()=>string};
  storage:{get:(ns:string,key:string)=>Promise<unknown>;set:(ns:string,key:string,v:unknown)=>Promise<void>};
  events:{on:(name:string,cb:(e:{namespace:string;key:string})=>void)=>()=>void}
};
type InternalVault={
  getConfig?:(key:string)=>unknown;
  getAvailablePathForAttachments?:(stem:string,ext:string,source?:TFile|null)=>Promise<string>;
};
const ns="nexus-attachments";
const localKey="nexus-attachments:";
export class Manager {
  policy=initial;
  pins=new Set<string>();
  private used:Record<string,number>={};
  private cache?:CacheAPI;
  private cloud:CacheFile[]=[];
  private refreshCloud=async()=>{
    if(!this.cacheReady)return;
    try{this.cloud=(await this.cacheList()).filter(f=>f.deferred)}
    catch(e){console.warn("读取云端附件列表失败",e)}
  };
  linkClick(event:MouseEvent){
    if(!this.cacheReady||this.policy.mode!=="lazy"||event.defaultPrevented||!this.cloud.length)return;
    const target=event.target instanceof Element?event.target.closest(".internal-link[data-href],.internal-embed[src]"):null;
    const link=target?.getAttribute("data-href")||target?.getAttribute("src");
    const note=this.app.workspace.getActiveFile()?.path;
    if(!link||!note||this.app.metadataCache.getFirstLinkpathDest(link,note))return;
    const remote=resolveAsset(link,note,this.cloud);
    if(!remote)return;
    event.preventDefault();event.stopPropagation();
    void this.download(remote.path).then(async()=>{
      await this.app.workspace.openLinkText(remote.path,note,true);
    }).catch(e=>new Notice("附件打开失败："+String(e)));
  }
  private detach?:()=>void;
  private serial=Promise.resolve();
  private cacheOff:(()=>void)[]=[];
  // Keep incoming blobs deferred until the first catch-up has delivered
  // the web policy, which may come after the attachments in the event log.
  private pendingPolicy=true;
  private caughtUp=false;
  private refreshAgain=false;
  private lastClean=0;
  rules:Rules=defaults;
  history:Batch[]=[];
  busy=false;
  progress="";
  revision=0;
  stopped=false;
  private sdk?:SDK;
  private off?:()=>void;
  private unhook?:()=>void;
  private listeners=new Set<()=>void>();
  private reservations=new Map<string,number>();
  private loading=false;
  private writing=false;
  private epoch=0;
  private creating=Promise.resolve();
  private port:Port;
  constructor(readonly app:App){
    const policy=app.loadLocalStorage(localKey+"policy");
    if(validPolicy(policy))this.policy=policy;
    this.pins=new Set(app.loadLocalStorage(localKey+"pins")??[]);
    this.used=app.loadLocalStorage(localKey+"used")??{};
    const vault=app.vault;
    const saved=app.loadLocalStorage(localKey+"rules");
    if(validRules(saved))this.rules=saved;
    this.history=app.loadLocalStorage(localKey+"history")??[];
    this.port={
      stat:path=>vault.getFileByPath(path)?.stat,
      exists:async path=>!!vault.getAbstractFileByPath(path)||await vault.adapter.exists(path),
      mkdir:dir=>this.mkdir(dir),
      rename:async(from,to)=>{
        const file=vault.getFileByPath(from);
        if(this.stopped||!file||!this.updatesLinks)throw Error("操作已停止，请检查自动更新内部链接设置");
        await app.fileManager.renameFile(file,to);
      }
    };
  }
  get cacheReady(){return !!this.cache&&!!this.sdk}
  bindCache(){
    const sdk=(window as unknown as {__NEXUS_SDK__?:SDK}).__NEXUS_SDK__;
    if(sdk?.fileCache===this.cache)return;
    this.detach?.();
    this.cacheOff.forEach(off=>off());this.cacheOff=[];
    this.cache=sdk?.fileCache;
    this.pendingPolicy=true;
    this.caughtUp=sdk?.sync?.getConnectionState()==="connected";
    if(!sdk||!this.cache)return;
    this.detach=this.cache.register(path=>(this.pendingPolicy||this.policy.mode!=="full")&&!!classify(path)&&this.supported(path));
    let timer=0;
    const update=()=>{
      clearTimeout(timer);
      timer=window.setTimeout(()=>{
        if(this.stopped)return;
        void this.refreshCloud().then(()=>this.notify());
        void this.loadNote(this.app.workspace.getActiveFile());
      },700);
    };
    this.cacheOff=[sdk.events.on("cache:changed",update),sdk.events.on("sync:complete",()=>{this.caughtUp=true;void this.refresh();update()}),()=>clearTimeout(timer)];
  }
  async cacheList(){
    return (await this.cache?.list()??[]).filter(f=>classify(f.path)&&this.supported(f.path));
  }
  private applyPolicy(policy:Policy){
    const was=this.pendingPolicy?"pending":this.policy.mode;
    this.pendingPolicy=false;
    this.policy=policy;
    this.app.saveLocalStorage(localKey+"policy",policy);
    this.notify();
    if(this.cache&&was!=="full"&&policy.mode==="full")void this.restoreAll();
    if(this.cache&&policy.mode==="lazy")void this.loadNote(this.app.workspace.getActiveFile());
  }
  private async restoreAll(){
    try{
      for(const f of await this.cacheList()){
        if(this.stopped||this.policy.mode!=="full")break;
        if(f.deferred)await this.download(f.path);
      }
    }catch(e){new Notice("附件补齐未完成，连接后请重新同步");console.warn(e)}
  }
  touch(path:string){
    if(Date.now()-(this.used[path]??0)<30000)return;
    this.used[path]=Date.now();
    this.app.saveLocalStorage(localKey+"used",this.used);
  }
  pin(path:string){
    if(this.pins.has(path))this.pins.delete(path);else this.pins.add(path);
    this.app.saveLocalStorage(localKey+"pins",[...this.pins]);
    this.notify();
  }
  async download(path:string){
    if(!this.cache||this.stopped)throw Error("请先连接 Nexus Sync 1.1.0");
    await this.cache.download(path);
    this.touch(path);
  }
  async release(paths:string[]){
    if(!this.cache||this.policy.mode==="full"||this.busy)throw Error("请切换至按需或手动模式，并等待整理完成");
    const done=await this.cache.release(paths.filter(path=>!this.pins.has(path)&&!!classify(path)));
    for(const path of done)delete this.used[path];
    this.app.saveLocalStorage(localKey+"used",this.used);
    this.notify();return done.length;
  }
  async loadNote(file:TFile|null){
    if(!file||!this.cache||!this.sdk||this.stopped)return;
    if(classify(file.path)){this.touch(file.path);return}
    if(this.pendingPolicy||this.policy.mode!=="lazy"||file.extension!=="md")return;
    const embeds=this.app.metadataCache.getFileCache(file)?.embeds??[];
    if(!embeds.length)return;
    const allowed=()=>!this.policy.wifi||(navigator as Navigator&{connection?:{type:string}}).connection?.type==="wifi";
    this.serial=this.serial.then(async()=>{
      const files=await this.cacheList();
      for(const {link} of embeds){
        if(this.stopped||this.policy.mode!=="lazy"||this.app.workspace.getActiveFile()?.path!==file.path)return;
        const f=resolveAsset(link,file.path,files);
        if(!f||classify(f.path)!=="Images")continue;
        if(this.app.metadataCache.getFirstLinkpathDest(link,file.path)&&f.deferred)continue;
        if(f.deferred&&allowed()){
          try{await this.download(f.path)}catch(error){console.warn("图片暂未下载",error)}
        }
        else if(!f.deferred)this.touch(f.path);
      }
    }).catch(e=>console.warn("图片加载失败，可在附件管理中重试",e));
    return this.serial;
  }
  async cleanup(){
    if(this.pendingPolicy||!this.cache||!this.sdk||this.stopped||this.busy||Date.now()-this.lastClean<60000)return;
    this.lastClean=Date.now();
    if(this.policy.mode==="full"||(!this.policy.days&&!this.policy.limit))return;
    const files=await this.cacheList();
    const keep=new Set(this.pins);
    const active=this.app.workspace.getActiveFile();
    if(active){
      keep.add(active.path);
      for(const {link} of this.app.metadataCache.getFileCache(active)?.embeds??[]){
        const f=resolveAsset(link,active.path,files);
        if(f)keep.add(f.path);
      }
    }
    const paths=eviction(files,this.policy,this.used,keep,Date.now());
    if(paths.length)await this.release(paths);
  }
  get linked(){return !!this.sdk}
  get updatesLinks(){return (this.app.vault as InternalVault).getConfig?.("alwaysUpdateLinks")===true}
  subscribe=(cb:()=>void)=>{this.listeners.add(cb);return ()=>{this.listeners.delete(cb)}};
  snapshot=()=>this.revision;
  notify(){this.revision++;this.listeners.forEach(cb=>cb())}
  async refresh(){
    if(this.loading){this.refreshAgain=true;return}
    if(this.stopped||this.writing)return;
    this.loading=true;
    const epoch=this.epoch;
    try{
      const sdk=(window as unknown as {__NEXUS_SDK__?:SDK}).__NEXUS_SDK__;
      this.bindCache();
      const current=sdk?.auth.getDeviceId()?sdk:undefined;
      if(current!==this.sdk){
        this.off?.();this.sdk=current;
        void this.refreshCloud();
        this.off=current?.events.on("storage:changed",e=>{
          if(e.namespace!==ns)return;
          if(e.key==="policy-"+current.auth.getDeviceId()){
            this.caughtUp=true;
            void this.refresh();
          }else if(e.key==="rules")void this.refresh();
        });
        this.notify();
      }
      if(!current)return;
      if(this.cache){
        const caughtUp=this.caughtUp;
        const policy=await current.storage.get(ns,"policy-"+current.auth.getDeviceId());
        if(this.stopped||current.fileCache!==this.cache)return;
        if(caughtUp){
          const next=validPolicy(policy)?policy:this.policy;
          if(this.pendingPolicy||JSON.stringify(next)!==JSON.stringify(this.policy))this.applyPolicy(next);
        }
        void this.cleanup().catch(e=>console.warn("缓存清理已跳过",e));
      }
      const value=await current.storage.get(ns,"rules") ?? await current.storage.get("attachments","rules");
      if(this.stopped||epoch!==this.epoch||!validRules(value)||!this.supported(value.root+"/file.png")||JSON.stringify(value)===JSON.stringify(this.rules))return;
      this.rules=value;
      this.app.saveLocalStorage(localKey+"rules",value);
      this.notify();
    }catch(e){console.warn("Nexus Attachments: 读取同步配置失败",e)}
    finally{this.loading=false;if(this.refreshAgain){this.refreshAgain=false;void this.refresh()}}
  }
  private reporting=false;
  async report(){
    const sdk=this.sdk;
    if(!sdk||this.reporting||this.busy||this.stopped)return;
    this.reporting=true;
    try{
      const key="summary-"+sdk.auth.getDeviceId();
      const previous=await sdk.storage.get(ns,key) as {data?:unknown}|null;
      if(this.stopped||this.busy||sdk!==this.sdk)return;
      const scanned=this.scan();
      const items=summarize(scanned.files,this.rules);
      const unlinkedItems=scanned.files
        .filter(f=>!f.refs.length)
        .sort((a,b)=>b.size-a.size||a.path.localeCompare(b.path))
        .slice(0,100)
        .map(f=>({path:f.path,kind:f.kind,size:f.size,mtime:f.mtime}));
      const files=await this.cacheList();
      const remote=files.filter(f=>f.deferred);
      const data=this.cache
        ? {...items,unlinkedItems,cloudBytes:remote.reduce((sum,f)=>sum+f.size,0),cloudCount:remote.length,policy:this.policy}
        : {...items,unlinkedItems};
      if(JSON.stringify(previous?.data)!==JSON.stringify(data)){
        await sdk.storage.set(ns,key,{data,at:Date.now()});
      }
    }catch(error){console.warn("附件统计同步失败",error)}
    finally{this.reporting=false}
  }
  async save(r:Rules){
    this.checkRoot(r);
    if(!validRules(r))throw Error("请填写仓库内的相对目录，不能使用隐藏目录、父路径或特殊字符");
    if(this.busy||this.writing)throw Error("请等待当前操作完成");
    this.writing=true;this.epoch++;
    try{
      if(this.sdk)await this.sdk.storage.set(ns,"rules",r);
      this.app.saveLocalStorage(localKey+"rules",r);
      this.rules=r;this.notify();
    }finally{this.writing=false}
  }
  private mkdir(path:string){
    const vault=this.app.vault;
    const task=this.creating.then(async()=>{
      if(!safePath(path))throw Error("无效目录");
      let dir="";
      for(const part of path.split("/")){
        dir=dir?dir+"/"+part:part;
        if(!vault.getFolderByPath(dir)){
          if(vault.getAbstractFileByPath(dir))throw Error("同名文件阻挡了目录："+dir);
          await vault.createFolder(dir);
        }
      }
    });
    this.creating=task.catch(()=>{});
    return task;
  }
  private async allocate(name:string,source:string|undefined,fallback:()=>Promise<string>){
    const r=this.rules;
    const kind=eligible(name,r);
    if(this.stopped||!r.auto||!kind||!this.supported(name)||source&&r.excluded.some(x=>inside(source,x)))return fallback();
    try{
      this.checkRoot(r);
      const dir=r.root+"/"+kind;
      await this.mkdir(dir);
      const now=Date.now();
      const used=new Set(this.app.vault.getFolderByPath(dir)?.children.map(f=>fold(f.path)));
      for(const f of this.cloud)used.add(fold(f.path));
      for(const [key,until] of this.reservations)if(until>now)used.add(key);else this.reservations.delete(key);
      for(let i=0;i<100;i++){
        const path=destination({path:name,kind,size:0,ctime:now,mtime:now,refs:source?[source]:[]},r,used);
        const key=fold(path);
        if(!await this.port.exists(path)&&!this.reservations.has(key)){
          this.reservations.set(key,now+60000);
          return path;
        }
      }
      throw Error("同名文件过多");
    }catch(e){
      new Notice("附件归档失败，将使用 Obsidian 原保存位置");
      console.warn("Nexus Attachments",e);
      return fallback();
    }
  }
  private supported(path:string){
    const custom=this.app.vault.configDir;
    return !inside(path,custom)&&!inside(path,"node_modules")&&!inside(path,".trash");
  }
  install(){
    const v=this.app.vault as InternalVault;
    const orig=v.getAvailablePathForAttachments;
    if(orig){
      const wrap=(stem:string,ext:string,source?:TFile|null)=>
        this.allocate(leaf(stem)+"."+ext,source?.path,()=>orig.call(v,stem,ext,source));
      v.getAvailablePathForAttachments=wrap;
      this.unhook=()=>{if(v.getAvailablePathForAttachments===wrap)v.getAvailablePathForAttachments=orig};
    }else{
      const fm=this.app.fileManager,original=fm.getAvailablePathForAttachment;
      const wrap=(name:string,source?:string)=>this.allocate(leaf(name),source,()=>original.call(fm,name,source));
      fm.getAvailablePathForAttachment=wrap;
      this.unhook=()=>{if(fm.getAvailablePathForAttachment===wrap)fm.getAvailablePathForAttachment=original};
    }
  }
  destroy(){this.stopped=true;this.detach?.();this.cacheOff.forEach(off=>off());this.off?.();this.unhook?.();this.listeners.clear()}
  scan(){
    const cache=this.app.metadataCache;
    const refs=references(cache.resolvedLinks);
    const addRef=(target:string,source:string)=>{
      const clean=target.trim().replace(/^!\[\[|^\[\[|\]\]$/g,"").replace(/^\/+/,"");
      if(!clean)return;
      let list=refs.get(clean);
      if(!list){list=[];refs.set(clean,list)}
      if(!list.includes(source)){list.push(source);list.sort()}
    };
    const allFiles=this.app.vault.getFiles();
    for(const f of allFiles){
      if(!f.path.toLowerCase().endsWith(".md"))continue;
      const media=cache.getFileCache?.(f)?.frontmatter?.media;
      if(!Array.isArray(media))continue;
      for(const entry of media){
        if(typeof entry==="string")addRef(entry,f.path);
      }
    }
    const inboxSettings=(this.app as unknown as {
      plugins?:{plugins?:Record<string,{settings?:{coverImagePath?:unknown;avatarImagePath?:unknown}}>}
    }).plugins?.plugins?.["nexus-inbox"]?.settings;
    if(inboxSettings){
      if(typeof inboxSettings.coverImagePath==="string")addRef(inboxSettings.coverImagePath,"Nexus Inbox");
      if(typeof inboxSettings.avatarImagePath==="string")addRef(inboxSettings.avatarImagePath,"Nexus Inbox");
    }
    const files:Asset[]=[];
    for(const f of allFiles){
      const kind=classify(f.path);
      if(!kind||!this.supported(f.path))continue;
      files.push({path:f.path,kind,refs:refs.get(f.path)??[],size:f.stat.size,mtime:f.stat.mtime,ctime:f.stat.ctime});
    }
    const broken=Object.entries(cache.unresolvedLinks).flatMap(([source,links])=>
      Object.keys(links).filter(path=>classify(leaf(path.split("#")[0]!))).map(path=>({source,path})));
    return {files,broken:broken.filter(x=>!resolveAsset(x.path,x.source,this.cloud))};
  }
  preview(files:Asset[]){
    this.checkRoot(this.rules);
    return plan(files,this.rules,this.app.vault.getAllLoadedFiles().map(f=>f.path).concat(this.cloud.map(f=>f.path)));
  }
  checkRoot(r:Rules){
    if(!validRules(r)||!this.supported(r.root+"/file.png"))throw Error("不能使用配置或依赖目录");
  }
  async findDuplicates(files:Asset[]){
    return this.run("校验附件",async()=>duplicates(files,async a=>{
      const f=this.app.vault.getFileByPath(a.path);
      if(!f||f.stat.size!==a.size||f.stat.mtime!==a.mtime||this.stopped)throw Error("文件变化，请重新扫描");
      return this.app.vault.readBinary(f);
    },(Platform.isMobile?32:128)*1024*1024));
  }
  private async run<T>(label:string,fn:()=>Promise<T>){
    if(this.busy)throw Error("请等待当前任务结束");
    this.busy=true;this.progress=label;this.notify();
    try{return await fn()}finally{this.busy=false;this.progress="";this.notify()}
  }
  async move(moves:Move[],undo=false){
    if(this.writing)throw Error("请等待规则保存完成");
    if(!this.updatesLinks)throw Error("请先在 Obsidian 设置 → 文件与链接中开启「自动更新内部链接」");
    if(!moves.length)throw Error("没有待移动的附件");
    const previous=this.history[0];
    if(undo&&(!previous||JSON.stringify(reversed(previous.moves))!==JSON.stringify(moves)))throw Error("撤销记录已变化，请刷新");
    const history=this.history.slice(undo?1:0);
    const rules=this.rules;
    this.checkRoot(rules);
    const reserved=new Set((await this.cacheList()).filter(f=>f.deferred).map(f=>fold(f.path)));
    for(const m of moves){
      if(reserved.has(fold(m.to)))throw Error("目标路径已有云端附件，请先下载或更改路径");
      if(!this.supported(m.from)||!this.supported(m.to))throw Error("不可移动配置目录内的文件");
      if(!undo&&(!eligible(m.from,rules)||!inside(m.to,rules.root+"/"+classify(m.from))))throw Error("规则已更改，请重新预览");
    }
    await this.run(undo?"正在撤销":"正在整理",async()=>{
      await execute(this.port,moves,b=>{
        // execute writes once before and once after each rename.
        // Only remove confirmed reversals from the stored undo stack.
        const last=b.moves.at(-1);
        const inFlight=last&&this.port.stat(last.from)?1:0;
        const completed=b.moves.length-inFlight;
        const batch=undo
          ? {time:previous!.time,moves:previous!.moves.slice(0,previous!.moves.length-completed)}
          : b;
        const updated=(batch.moves.length?[batch,...history]:history).slice(0,10);
        this.app.saveLocalStorage(localKey+"history",updated);
        this.history=updated;
      },n=>{this.progress=n+" / "+moves.length;this.notify()});
    });
  }
}
