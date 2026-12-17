import {describe,it,expect,vi} from "vitest";
import {resolve,validLayout,type Catalog} from "../src/editor/model";
import NexusRibbon from "../src/main";

const catalog:Catalog={device:"phone",platform:"mobile",commands:[],tools:[
  {id:"graph",icon:"network",title:"图谱"},{id:"search",icon:"search",title:"搜索"}
]};
const layout={rows:[{id:"search",hidden:true}]};
describe("Nexus Ribbon",()=>{
  it("uses the most specific nonempty layout and appends new tools",()=>{
    const lib={global:layout,mobile:layout,"device-phone":layout};
    expect(resolve(catalog,lib).active).toBe("device-phone");
    expect(resolve(catalog,{...lib,"device-phone":{rows:[]}}).active).toBe("mobile");
    expect(resolve(catalog,{global:layout}).rows.map(r=>r.id)).toEqual(["search","graph"]);
    expect(resolve({...catalog,platform:"desktop"},{mobile:layout}).active).toBeUndefined();
  });
  it("rejects duplicate ids and mismatched command bindings",()=>{
    expect(validLayout({rows:[...layout.rows,...layout.rows]})).toBe(false);
    expect(validLayout({rows:[{id:"graph",hidden:false,command:"other"}]})).toBe(false);
    expect(validLayout({rows:[]})).toBe(true);
  });
  it("applies the mobile layout, publishes a catalog, and restores on unload",async()=>{
    const items=catalog.tools.map(t=>({...t,hidden:false,buttonEl:{style:{color:""}}}));
    const storage={get:vi.fn(async (_:string,key:string)=>key==="mobile"?layout:null),set:vi.fn()};
    const off=vi.fn();
    vi.stubGlobal("window",{__NEXUS_SDK__:{auth:{getDeviceId:()=>"phone"},storage,events:{on:()=>off}}});
    try{
      const plugin=Object.assign(new NexusRibbon(),{app:{},ribbon:{items,onChange:vi.fn()}});
      await plugin.refresh();
      expect(storage.set).toHaveBeenCalledWith("ribbon","catalog-phone",expect.objectContaining({platform:"mobile"}));
      expect(items[0]).toMatchObject({id:"search",hidden:true});
      plugin.onunload();
      expect(items.map(t=>t.id)).toEqual(["graph","search"]);
      expect(items.every(t=>!t.hidden)).toBe(true);
      expect(off).toHaveBeenCalled();
    }finally{vi.unstubAllGlobals()}
  });
});

it("keeps native settings across workspace saves and invokes grouped commands only on click",async()=>{
  const {Menu}=await import("obsidian");
  const button=()=>({style:{color:""},click:vi.fn()});
  const items=catalog.tools.map(t=>({...t,hidden:false,buttonEl:button()}));
  const executeCommandById=vi.fn();
  const serialize=()=>({hiddenItems:Object.fromEntries(items.map(i=>[i.id,i.hidden]))});
  const ribbon={items,onChange:vi.fn(),serialize,makeRibbonItemButton:(_icon,_title,click)=>({...button(),click})};
  const plugin=Object.assign(new NexusRibbon(),{app:{commands:{listCommands:()=>[{id:"daily",name:"日记"}],executeCommandById}},ribbon});
  const rows=[{id:"search",hidden:true},{id:"shortcut:daily",command:"daily",group:"常用",hidden:false}];
  const storage={get:async(_,key)=>key==="mobile"?{rows}:null,set:vi.fn()};
  vi.stubGlobal("window",{__NEXUS_SDK__:{auth:{getDeviceId:()=>"phone"},storage,events:{on:vi.fn()}}});
  try{
    plugin.protectNativeLayout(ribbon);
    await plugin.refresh();
    expect(ribbon.serialize().hiddenItems).toEqual({graph:false,search:false});
    expect(executeCommandById).not.toHaveBeenCalled();
    items.find(t=>t.title==="常用").buttonEl.click({});
    Menu.actions.at(-1)();
    expect(executeCommandById).toHaveBeenCalledWith("daily");
    plugin.onunload();
    expect(ribbon.serialize).toBe(serialize);
    expect(items.map(t=>t.id)).toEqual(["graph","search"]);
  }finally{vi.unstubAllGlobals()}
});

it("publishes the Nexus Ribbon launcher, lets the device hide it and restores it on unload",async()=>{
  const id="nexus-ribbon:Nexus Ribbon";
  const launcher={id,title:"Nexus Ribbon",icon:"panel-left",hidden:false,buttonEl:{style:{color:""}}};
  const generated={...launcher,id:"nexus-ribbon:extra:group:tools"};
  const items=[{...launcher,id:"search",title:"Search"},launcher,generated];
  const storage={
    get:async (_:string,key:string)=>key==="device-phone"?{rows:[{id,hidden:true}]}:null,
    set:vi.fn()
  };
  vi.stubGlobal("window",{__NEXUS_SDK__:{auth:{getDeviceId:()=>"phone"},storage,events:{on:vi.fn()}}});
  try{
    const plugin=Object.assign(new NexusRibbon(),{app:{},ribbon:{items,onChange:vi.fn()}});
    await plugin.refresh();
    expect(storage.set.mock.calls[0][2].tools.map(t=>t.id)).toEqual(["search",id]);
    expect(items[0]).toBe(launcher);
    expect(launcher.hidden).toBe(true);
    plugin.onunload();
    expect(launcher.hidden).toBe(false);
    expect(items[1]).toBe(launcher);
  }finally{vi.unstubAllGlobals()}
});

it("offers Nexus Ribbon in the phone menu without recursively launching it", async()=>{
  const {Menu}=await import("obsidian");
  Menu.actions.length=0;
  Menu.titles.length=0;
  const executeCommandById=vi.fn();
  const click=vi.fn();
  const launcher={id:"nexus-ribbon:Nexus Ribbon",title:"Nexus Ribbon",hidden:false,icon:"panel-left",buttonEl:{click}};
  const plugin=Object.assign(new NexusRibbon(),{app:{commands:{executeCommandById}},ribbon:{items:[launcher]}});
  plugin.launch();
  expect(Menu.titles).toEqual(["Nexus Ribbon"]);
  Menu.actions[0]();
  expect(executeCommandById).toHaveBeenCalledWith("nexus-ribbon:manage");
  expect(click).not.toHaveBeenCalled();
  launcher.hidden=true;
  plugin.launch();
  expect(Menu.titles.at(-1)).toBe("管理工具栏");
});
