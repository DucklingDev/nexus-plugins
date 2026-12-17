import {explorerStyle} from "./core";
import {ItemView,Plugin,PluginSettingTab,WorkspaceLeaf,TFile} from "obsidian";
import {createRoot,type Root} from "react-dom/client";
import {Manager} from "./manager";
import {Dashboard,Settings} from "./ui";

const viewType="nexus-attachments";
class AttachmentView extends ItemView{
  private root?:Root;
  constructor(leaf:WorkspaceLeaf,private manager:Manager){super(leaf)}
  getViewType(){return viewType}
  getDisplayText(){return "附件管理"}
  getIcon(){return "paperclip"}
  async onOpen(){
    this.contentEl.addClass("nxa-host");
    this.root=createRoot(this.contentEl);
    this.root.render(<Dashboard manager={this.manager}/>);
  }
  async onClose(){this.root?.unmount()}
}

export default class Attachments extends Plugin{
  private manager!:Manager;
  async onload(){
    const manager=this.manager=new Manager(this.app);
    manager.bindCache();
    this.registerDomEvent(document,"click",e=>manager.linkClick(e),true);
    this.registerDomEvent(window,"nexus-sdk-ready" as keyof WindowEventMap,()=>{manager.bindCache();void manager.refresh()});
    this.registerEvent(this.app.workspace.on("file-open",file=>void manager.loadNote(file)));
    this.registerEvent(this.app.metadataCache.on("changed",file=>{
      if(file===this.app.workspace.getActiveFile())void manager.loadNote(file);
    }));
    this.registerView(viewType,leaf=>new AttachmentView(leaf,manager));
    const open=async()=>{
      const ws=this.app.workspace;
      const existing=ws.getLeavesOfType(viewType)[0];
      const leaf=existing??ws.getLeaf("tab");
      if(!existing)await leaf.setViewState({type:viewType,active:true});
      await ws.revealLeaf(leaf);
    };
    this.addRibbonIcon("paperclip","附件管理",()=>void open());
    this.addCommand({id:"open",name:"打开附件管理",callback:()=>void open()});
    this.addSettingTab(new class extends PluginSettingTab{
      private root?:Root;
      display(){
        this.hide();this.containerEl.empty();
        this.root=createRoot(this.containerEl);
        this.root.render(<Settings manager={manager}/>);
      }
      hide(){this.root?.unmount();this.root=undefined}
    }(this.app,this));
    this.app.workspace.onLayoutReady(()=>{
      if(manager.stopped)return;
      const style=document.createElement("style");
      document.head.append(style);
      let reportTimer=0;
      const update=()=>{
        const css=explorerStyle(manager.rules);
        if(style.textContent!==css)style.textContent=css;
        clearTimeout(reportTimer);
        reportTimer=window.setTimeout(()=>void manager.report(),2000);
      };
      this.register(manager.subscribe(update));
      this.register(()=>{style.remove();clearTimeout(reportTimer)});
      update();
      manager.install();
      void manager.refresh().then(()=>manager.loadNote(this.app.workspace.getActiveFile()));
      this.registerInterval(window.setInterval(()=>void manager.refresh(),30000));
      this.registerDomEvent(document,"visibilitychange",()=>{if(!document.hidden)void manager.refresh()});
      let timer=0;
      const changed=()=>{
        clearTimeout(timer);
        timer=window.setTimeout(()=>{if(!manager.busy)manager.notify()},700);
      };
      this.register(()=>clearTimeout(timer));
      const onFile=(f:unknown)=>{if(f instanceof TFile)changed()};
      this.registerEvent(this.app.vault.on("create",onFile));
      this.registerEvent(this.app.vault.on("delete",onFile));
      this.registerEvent(this.app.vault.on("rename",onFile));
      this.registerEvent(this.app.vault.on("modify",onFile));
      this.registerEvent(this.app.metadataCache.on("resolved",changed));
    });
  }
  onunload(){this.manager.destroy()}
}
