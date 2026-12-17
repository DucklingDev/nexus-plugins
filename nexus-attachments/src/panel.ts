import {initial,modes as syncModes,validPolicy,type Policy} from "./cache";
import {classify,leaf,pretty,types,type Kind,type summarize} from "./core";

type UnlinkedItem={path:string;kind:Kind;size:number;mtime?:number};
type VaultFile={fileId:string;path:string;size:number;mtime:number;sha256?:string;version?:number};
type PanelActions={
  vaultFiles?:VaultFile[];
  previewFile?:(path:string)=>void;
  deleteFile?:(path:string)=>Promise<void>;
};
type Summary={at:number;data:ReturnType<typeof summarize>&{unlinkedItems?:UnlinkedItem[];cloudCount?:number;cloudBytes?:number;policy?:Policy}};
const count=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
export function isSummary(input:unknown):input is Summary{
  const s=input as Summary;
  const d=s?.data;
  return !!d&&count(s.at)&&[d.count,d.bytes,d.pending,d.unlinked].every(count)&&
    Array.isArray(d.categories)&&d.categories.length===Object.keys(types).length&&
    d.categories.every(c=>c&&Object.hasOwn(types,c.kind)&&count(c.count)&&count(c.bytes));
}

const CAT_COLORS:Record<Kind,string>={
  Images:"#6366f1",
  Videos:"#8b5cf6",
  Audio:"#10b981",
  Documents:"#f59e0b",
  Archives:"#0ea5e9",
  Others:"#64748b"
};

function item(tag:string,text:string,cls?:string){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.textContent=text;
  return node;
}

let panelDevice="";
let activeFilter:"all"|"unlinked"|Kind="all";
let searchQuery="";
const selectedPaths=new Set<string>();
let confirmDeletePath="";
let confirmBatch=false;
let deleting=false;

export function renderPanel(
  entries:Record<string,{value:unknown}>,
  devices:{id:string;name:string;online?:boolean;platform?:string}[],
  actions:PanelActions={}
){
  const reports=new Map<string,Summary>();
  for(const [key,{value}] of Object.entries(entries)){
    if(key.startsWith("summary-")&&isSummary(value))reports.set(key.slice(8),value);
  }
  const source=document.querySelector<HTMLElement>("#source")!;
  const ids=[...reports.keys()].sort((a,b)=>{
    const da=devices.find(d=>d.id===a);
    const db=devices.find(d=>d.id===b);
    const pDiff=Number(isMobilePlatform(da?.platform))-Number(isMobilePlatform(db?.platform));
    return pDiff!==0?pDiff:reports.get(b)!.at-reports.get(a)!.at;
  });
  if(!reports.has(panelDevice))panelDevice=ids[0]??"";
  source.hidden=!ids.length;

  const draw=()=>{
    const buttons=ids.map(id=>{
      const dev=devices.find(d=>d.id===id);
      const btn=document.createElement("button");
      btn.type="button";
      btn.setAttribute("aria-pressed",String(id===panelDevice));
      btn.title=(dev?.name||id)+(dev?.platform?" · "+dev.platform:"")+(dev?.online?" · 在线":" · 离线");
      btn.append(deviceIcon(dev?.platform),dev?.name||"设备 · "+id.slice(-6));
      btn.onclick=()=>{
        if(panelDevice===id)return;
        panelDevice=id;
        draw();
      };
      return btn;
    });
    source.replaceChildren(...buttons);

    const summary=reports.get(panelDevice);
    const stamp=document.getElementById("stamp")!;
    const modeBadge=document.getElementById("panel-mode")!;
    const cloudBanner=document.getElementById("cloud-banner")!;
    const metrics=document.getElementById("metrics")!;
    const categories=document.getElementById("categories")!;
    const stackBar=document.getElementById("stack-bar")!;
    const distTotal=document.getElementById("dist-total")!;
    const unlinkedCard=document.getElementById("unlinked-card")!;
    const unlinkedCount=document.getElementById("unlinked-count")!;
    const unlinkedList=document.getElementById("unlinked-list")!;
    metrics.replaceChildren();categories.replaceChildren();stackBar.replaceChildren();cloudBanner.replaceChildren();unlinkedList.replaceChildren();
    document.getElementById("distribution")!.hidden=!summary;
    unlinkedCard.hidden=!summary;
    if(!summary){
      modeBadge.hidden=true;
      cloudBanner.hidden=true;
      stamp.textContent="等待设备上报。请在 Obsidian 中启用 Nexus Attachments 并连接 Nexus Sync。";
      return;
    }
    const {data}=summary;
    stamp.textContent="上次同步统计 · "+new Date(summary.at).toLocaleString();

    const policyMode=validPolicy(data.policy)?data.policy.mode:undefined;
    if(policyMode){
      modeBadge.textContent=syncModes[policyMode];
      modeBadge.hidden=false;
    }else{
      modeBadge.hidden=true;
    }

    const hasCloud=count(data.cloudCount)&&count(data.cloudBytes)&&(data.cloudCount!>0||data.cloudBytes!>0);
    if(hasCloud){
      cloudBanner.hidden=false;
      const left=document.createElement("span");
      left.append("云端按需缓存已为当前设备节省 ",item("strong",pretty(data.cloudBytes!)));
      const right=document.createElement("div");
      right.className="cloud-banner-pills";
      right.append(
        item("span","仅云端 "+data.cloudCount+" 个"),
        item("span","全库合计 "+pretty(data.bytes+data.cloudBytes!))
      );
      cloudBanner.append(left,right);
    }else{
      cloudBanner.hidden=true;
    }

    const cards=[
      {label:"本机附件",value:String(data.count),sub:"已缓存到本地的受支持文件"},
      {label:"本机占用",value:pretty(data.bytes),sub:hasCloud?"含云端合计 "+pretty(data.bytes+data.cloudBytes!):"当前设备本地磁盘空间"},
      {label:"待整理",value:String(data.pending),sub:data.pending?"尚未归档到分类目录":"所有附件均已归档"},
      {label:"未引用",value:String(data.unlinked),sub:data.unlinked?"未被笔记或 Inbox 引用":"全部附件均被引用"}
    ];
    const iconPaths=[
      "M21 10 11 20a6 6 0 0 1-8-9l10-9a4 4 0 0 1 6 6L9 17a2 2 0 0 1-3-3l9-9",
      "M2 13h20v7H2zM2 13l4-9h12l4 9M6 16.5h1m3 0h1",
      "M3 8h18v12H3zM3 8V4h7l3 4m-1 3v6m-3-3h6",
      "M3 3l18 18M9 15l-2 2m10-10-2 2M9 8l1-1m4 10-1 1M8 12l-3 3a3 3 0 0 0 4 4l3-3m4-4 3-3a3 3 0 0 0-4-4l-3 3"
    ];
    cards.forEach((c,idx)=>{
      const card=document.createElement("article");
      const icon=document.createElement("span");
      icon.className="icon";
      icon.setAttribute("aria-hidden","true");
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      const path=document.createElementNS(svg.namespaceURI,"path");
      svg.setAttribute("viewBox","0 0 24 24");
      path.setAttribute("d",iconPaths[idx]!);
      svg.append(path);icon.append(svg);
      const head=item("div",c.label);head.append(icon);
      card.append(head,item("strong",c.value),item("div",c.sub,"metric-sub"));
      metrics.append(card);
    });

    const sorted=[...data.categories].sort((a,b)=>b.bytes-a.bytes||b.count-a.count);
    distTotal.textContent=data.count+" 个文件 · "+pretty(data.bytes);

    stackBar.hidden=data.bytes<=0;
    for(const c of sorted){
      if(c.bytes<=0)continue;
      const seg=document.createElement("div");
      seg.className="stack-seg";
      seg.style.width=(c.bytes/Math.max(1,data.bytes)*100).toFixed(2)+"%";
      seg.style.background=CAT_COLORS[c.kind];
      seg.title=types[c.kind]+" · "+pretty(c.bytes);
      stackBar.append(seg);
    }

    for(const c of sorted){
      const row=document.createElement("div");
      row.className=c.count===0?"cat-row is-empty":"cat-row";
      const pct=data.bytes>0?(c.bytes/data.bytes)*100:0;

      const label=document.createElement("span");
      label.className="cat-label";
      const dot=document.createElement("span");
      dot.className="cat-dot";
      dot.style.background=CAT_COLORS[c.kind];
      label.append(dot,types[c.kind]);

      const track=document.createElement("div");
      track.className="cat-track";
      const fill=document.createElement("div");
      fill.className="cat-fill";
      fill.style.width=(pct>0?Math.max(pct,2):0).toFixed(1)+"%";
      fill.style.background=CAT_COLORS[c.kind];
      track.append(fill);

      const pctText=c.bytes>0?(pct<1?"<1%":Math.round(pct)+"%"):"0%";
      row.append(
        label,
        track,
        item("span",pctText,"cat-pct"),
        item("small",c.count+" 个"),
        item("b",pretty(c.bytes))
      );
      categories.append(row);
    }

    const unlinkedItems=Array.isArray(data.unlinkedItems)
      ? data.unlinkedItems.filter(u=>u&&typeof u.path==="string"&&Object.hasOwn(types,u.kind)&&count(u.size))
      : [];
    const unlinkedSet=new Set(unlinkedItems.map(u=>u.path));

    // Merge server vault attachments (all files) with device unlinked status
    type BrowserItem={path:string;kind:Kind;size:number;mtime:number;unlinked:boolean};
    let allAttachments:BrowserItem[]=[];
    if(Array.isArray(actions.vaultFiles)){
      for(const f of actions.vaultFiles){
        if(!f||typeof f.path!=="string")continue;
        const kind=classify(f.path);
        if(!kind)continue;
        allAttachments.push({
          path:f.path,
          kind,
          size:Number(f.size)||0,
          mtime:Number(f.mtime)||0,
          unlinked:unlinkedSet.has(f.path)
        });
      }
      allAttachments.sort((a,b)=>b.mtime-a.mtime||b.size-a.size);
    }else{
      allAttachments=unlinkedItems.map(u=>({path:u.path,kind:u.kind,size:u.size,mtime:u.mtime??0,unlinked:true}));
    }

    // Prune stale selections
    const validPathSet=new Set(allAttachments.map(a=>a.path));
    for(const p of [...selectedPaths])if(!validPathSet.has(p))selectedPaths.delete(p);

    const filtersEl=document.getElementById("browser-filters")!;
    const searchEl=document.getElementById("browser-search") as HTMLInputElement|null;
    const batchBtn=document.getElementById("batch-delete") as HTMLButtonElement|null;

    const renderBrowser=()=>{
      const filterOpts:Array<{id:"all"|"unlinked"|Kind;label:string}>=[
        {id:"all",label:`全部 (${allAttachments.length})`},
        {id:"unlinked",label:`未引用 (${allAttachments.filter(a=>a.unlinked).length})`},
        ...(Object.keys(types) as Kind[])
          .map(k=>({id:k,label:`${types[k]} (${allAttachments.filter(a=>a.kind===k).length})`}))
          .filter(o=>!o.label.endsWith("(0)"))
      ];
      if(!filterOpts.some(o=>o.id===activeFilter))activeFilter="all";

      filtersEl.replaceChildren(...filterOpts.map(o=>{
        const b=document.createElement("button");
        b.type="button";
        b.textContent=o.label;
        b.setAttribute("aria-pressed",String(activeFilter===o.id));
        b.onclick=()=>{activeFilter=o.id;confirmDeletePath="";confirmBatch=false;renderBrowser()};
        return b;
      }));

      const q=searchQuery.trim().toLowerCase();
      const visible=allAttachments.filter(a=>{
        if(activeFilter==="unlinked"&&!a.unlinked)return false;
        if(activeFilter!=="all"&&activeFilter!=="unlinked"&&a.kind!==activeFilter)return false;
        if(q&&!a.path.toLowerCase().includes(q))return false;
        return true;
      });

      unlinkedCount.textContent=`共 ${visible.length} 个`;
      if(batchBtn){
        const selCount=selectedPaths.size;
        batchBtn.hidden=!actions.deleteFile||selCount===0;
        batchBtn.disabled=deleting;
        batchBtn.textContent=deleting
          ? "删除中…"
          : confirmBatch
            ? `确认删除 ${selCount} 个？`
            : `删除所选 (${selCount})`;
        batchBtn.onclick=async()=>{
          if(!actions.deleteFile||deleting||selectedPaths.size===0)return;
          if(!confirmBatch){confirmBatch=true;renderBrowser();return}
          deleting=true;confirmBatch=false;renderBrowser();
          const targets=[...selectedPaths];
          try{
            for(const p of targets){
              await actions.deleteFile(p);
              selectedPaths.delete(p);
            }
          }finally{
            deleting=false;
          }
        };
      }

      unlinkedList.replaceChildren();
      if(visible.length===0){
        unlinkedList.append(item("div",activeFilter==="unlinked"?"✓ 所有附件均已被笔记或 Nexus Inbox 引用":"当前筛选条件下没有附件","unlinked-empty"));
        return;
      }

      for(const u of visible){
        const row=document.createElement("div");
        row.className="unlinked-row";

        if(actions.deleteFile){
          const cb=document.createElement("input");
          cb.type="checkbox";
          cb.className="unlinked-check";
          cb.checked=selectedPaths.has(u.path);
          cb.disabled=deleting;
          cb.setAttribute("aria-label","选择 "+leaf(u.path));
          cb.onchange=()=>{
            if(cb.checked)selectedPaths.add(u.path);
            else selectedPaths.delete(u.path);
            confirmBatch=false;
            renderBrowser();
          };
          row.append(cb);
        }

        const main=document.createElement("div");
        main.className="unlinked-main";
        if(actions.previewFile){
          main.title="点击在线预览";
          main.onclick=()=>actions.previewFile!(u.path);
        }
        const dot=document.createElement("span");
        dot.className="cat-dot";
        dot.style.background=CAT_COLORS[u.kind];
        const info=document.createElement("div");
        info.className="unlinked-info";
        const titleRow=document.createElement("div");
        titleRow.className="unlinked-title-row";
        titleRow.append(item("div",leaf(u.path),"unlinked-name"));
        if(u.unlinked)titleRow.append(item("span","未引用","unlinked-badge"));
        info.append(titleRow,item("div",u.path,"unlinked-path"));
        main.append(dot,info);

        const meta=document.createElement("div");
        meta.className="unlinked-meta";
        meta.append(item("span",types[u.kind],"unlinked-tag"),item("span",pretty(u.size),"unlinked-size"));

        if(actions.previewFile){
          const viewBtn=document.createElement("button");
          viewBtn.type="button";
          viewBtn.className="row-btn";
          viewBtn.textContent="查看";
          viewBtn.onclick=(e)=>{e.stopPropagation();actions.previewFile!(u.path)};
          meta.append(viewBtn);
        }

        if(actions.deleteFile){
          if(confirmDeletePath===u.path){
            const bar=document.createElement("span");
            bar.className="confirm-bar";
            const ok=document.createElement("button");
            ok.type="button";
            ok.className="danger-btn";
            ok.disabled=deleting;
            ok.textContent=deleting?"删除中…":"确认删除";
            ok.onclick=async(e)=>{
              e.stopPropagation();
              if(deleting)return;
              deleting=true;renderBrowser();
              try{
                await actions.deleteFile!(u.path);
                selectedPaths.delete(u.path);
                confirmDeletePath="";
              }finally{
                deleting=false;
              }
            };
            const cancel=document.createElement("button");
            cancel.type="button";
            cancel.className="row-btn";
            cancel.textContent="取消";
            cancel.onclick=(e)=>{e.stopPropagation();confirmDeletePath="";renderBrowser()};
            bar.append(ok,cancel);
            meta.append(bar);
          }else{
            const delBtn=document.createElement("button");
            delBtn.type="button";
            delBtn.className="danger-btn";
            delBtn.disabled=deleting;
            delBtn.textContent="删除";
            delBtn.onclick=(e)=>{e.stopPropagation();confirmDeletePath=u.path;confirmBatch=false;renderBrowser()};
            meta.append(delBtn);
          }
        }

        row.append(main,meta);
        unlinkedList.append(row);
      }
    };

    if(searchEl){
      searchEl.value=searchQuery;
      searchEl.oninput=()=>{searchQuery=searchEl.value;renderBrowser()};
    }
    renderBrowser();
  };
  draw();
}

type Entry={value:unknown;version:number};
type SavePolicy=(key:string,value:unknown,version:number)=>Promise<Entry>;
type Device={id:string;name:string;online?:boolean;platform?:string};
let editing=false,sending=false,base=0,device="";

function isMobilePlatform(platform?:string){
  return /^(android|ios|mobile)$/i.test(platform||"");
}
function deviceIcon(platform?:string){
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  const path=document.createElementNS(ns,"path");
  path.setAttribute("d",isMobilePlatform(platform)
    ? "M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM11 18h2"
    : "M4 4h16q2 0 2 2v10H2V6q0-2 2-2ZM12 16v4m-5 0h10");
  svg.append(path);
  return svg;
}

export function renderDeviceSettings(entries:Record<string,Entry>,devices:Device[],set:SavePolicy){
  const container=document.querySelector<HTMLElement>("#policy-device")!;
  const box=document.querySelector<HTMLElement>("#device-policy")!;
  box.hidden=false;
  const state=document.querySelector<HTMLElement>("#policy-state")!;
  const form=document.querySelector<HTMLFormElement>("#policy-form")!;
  const ids=devices
    .filter(d=>/^[a-zA-Z0-9._-]{1,121}$/.test(d.id))
    .sort((a,b)=>Number(isMobilePlatform(a.platform))-Number(isMobilePlatform(b.platform)));

  let selectedId=ids.find(d=>d.id===device)?.id??ids[0]?.id??"";
  form.hidden=!selectedId;
  container.hidden=!selectedId;
  if(!selectedId){
    container.replaceChildren();
    state.textContent="当前暂无设备，请先在 Nexus Sync 注册设备。";
    return;
  }

  let buttons:HTMLButtonElement[]=[];
  const syncButtons=(disabled:boolean)=>{
    for(const btn of buttons){
      btn.setAttribute("aria-pressed",String(btn.dataset.deviceId===selectedId));
      btn.disabled=disabled;
    }
  };

  const draw=()=>{
    const id=selectedId;
    const summary=entries["summary-"+id]?.value;
    const fallback=isSummary(summary)&&validPolicy(summary.data.policy)?summary.data.policy:initial;
    const entry=entries["policy-"+id];
    const policy=validPolicy(entry?.value)?entry.value:fallback;
    const online=ids.find(d=>d.id===id)?.online;
    state.textContent=online?"仅修改所选设备。同步后生效。":"仅修改所选设备。设备下次连接并同步后生效。";
    renderPolicy(id,policy,entry,set,syncButtons);
  };

  if(!sending&&!editing){
    buttons=ids.map(d=>{
      const btn=document.createElement("button");
      btn.type="button";
      btn.dataset.deviceId=d.id;
      btn.title=(d.name||d.id)+(d.platform?" · "+d.platform:"")+(d.online?" · 在线":" · 离线");
      btn.append(deviceIcon(d.platform),d.name||d.id);
      btn.onclick=()=>{
        if(editing||sending||selectedId===d.id)return;
        selectedId=d.id;
        draw();
      };
      return btn;
    });
    container.replaceChildren(...buttons);
  }else{
    buttons=Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
  }
  draw();
}
function renderPolicy(
  selectedId:string,
  policy:Policy,
  entry:Entry|undefined,
  set:SavePolicy,
  syncButtons:(disabled:boolean)=>void
){
  const form=document.querySelector<HTMLFormElement>("#policy-form")!;
  const modes=Array.from(form.querySelectorAll<HTMLInputElement>('input[name="sync-mode"]'));
  const selected=()=>modes.find(input=>input.checked)?.value;
  const wifi=document.querySelector<HTMLInputElement>("#wifi")!;
  const limit=document.querySelector<HTMLInputElement>("#limit")!;
  const days=document.querySelector<HTMLInputElement>("#days")!;
  const save=document.querySelector<HTMLButtonElement>("#save-policy")!;
  const message=document.getElementById("policy-message")!;
  let version=entry?.version??0;
  if(device!==selectedId){device=selectedId;editing=false;message.textContent=""}
  function update(){
    syncButtons(editing||sending);
    for(const radio of modes)radio.disabled=sending;
    document.getElementById("cache-fields")!.hidden=selected()==="full";
    document.getElementById("wifi-row")!.hidden=selected()!=="lazy";
    document.querySelector<HTMLButtonElement>("#cancel-policy")!.disabled=sending||!editing;
    limit.disabled=days.disabled=sending||selected()==="full";
    wifi.disabled=sending||selected()!=="lazy";
    save.disabled=!editing||sending||version!==base;
    if(editing&&version!==base)message.textContent="设备策略已更新，请放弃修改后重新编辑。";
  }
  const reset=()=>{
    editing=false;base=version;
    for(const radio of modes)radio.checked=radio.value===policy.mode;
    wifi.checked=policy.wifi;
    limit.value=String(policy.limit);days.value=String(policy.days);
    update();
  };
  if(!editing&&!sending)reset();else update();
  form.oninput=()=>{editing=true;message.textContent="";update()};
  document.getElementById("cancel-policy")!.onclick=()=>{if(!sending){message.textContent="";reset()}};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(save.disabled)return;
    const next={mode:selected(),wifi:wifi.checked,days:Number(days.value),limit:Number(limit.value)};
    if(!validPolicy(next))return;
    sending=true;update();
    try{
      const saved=await set("policy-"+device,next,base);
      policy=next;version=base=saved.version;editing=false;message.textContent="";
    }catch(e){message.textContent=String(e)}
    finally{sending=false;update()}
  };
}
