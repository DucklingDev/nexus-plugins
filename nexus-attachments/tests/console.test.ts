import {it,expect,vi} from "vitest";
import {defaults} from "../src/core";

it("keeps an edited draft on a remote change and saves against the refreshed version",async()=>{
  const elements:Record<string,any>={};
  const radios=["full","lazy","manual"].map(value=>({value,checked:false}));
  const element=()=>{
    const el:any={
      children:[] as any[],
      dataset:{} as Record<string,string>,
      attrs:{} as Record<string,string>,
      add(){},
      append(...items:any[]){el.children.push(...items)},
      replaceChildren(...items:any[]){el.children=[...items]},
      setAttribute(k:string,v:string){el.attrs[k]=v},
      getAttribute(k:string){return el.attrs[k]},
      querySelectorAll:(sel:string)=>sel==="button"?el.children:radios
    };
    return el;
  };
  const node=(key:string)=>elements[key]??=element();
  let changed=()=>{};
  let entry={value:defaults,version:1};
  const set=vi.fn(async(_key:string,value:typeof defaults,version:number)=>entry={value,version:version+1});
  vi.stubGlobal("window",{setTimeout:()=>1});
  vi.stubGlobal("Option",class {});
  vi.stubGlobal("document",{querySelector:node,getElementById:(id:string)=>node("#"+id),createElement:element,createElementNS:element,documentElement:{dataset:{}}});
  vi.stubGlobal("NexusConsole",{context:async()=>({vault:"demo",theme:"dark",devices:[{id:"mac",name:"Mac",platform:"macos",online:true},{id:"phone",name:"手机",platform:"android",online:false}]}),set,
    list:async()=>({rules:entry}),onChange:(cb:()=>void)=>{changed=cb}});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  try{
    await import("../src/console");await tick();
    expect(node("#folder").value).toBe("Attachments");
    const deviceBox=node("#policy-device");
    expect(deviceBox.children).toHaveLength(2);
    expect(deviceBox.children[0].dataset.deviceId).toBe("mac");
    expect(deviceBox.children[0].getAttribute("aria-pressed")).toBe("true");
    deviceBox.children[1].onclick();
    expect(deviceBox.children[1].getAttribute("aria-pressed")).toBe("true");
    expect(node("#policy-state").textContent).toContain("下次连接");
    expect(node("#cache-fields").hidden).toBe(true);
    expect(node("#wifi-row").hidden).toBe(true);
    radios.forEach(r=>r.checked=r.value==="lazy");node("#policy-form").oninput();
    expect(node("#cache-fields").hidden).toBe(false);
    expect(node("#wifi-row").hidden).toBe(false);
    radios.forEach(r=>r.checked=r.value==="manual");node("#policy-form").oninput();
    expect(node("#cache-fields").hidden).toBe(false);
    expect(node("#wifi-row").hidden).toBe(true);
    expect(deviceBox.children[0].disabled).toBe(true);
    await node("#policy-form").onsubmit({preventDefault(){}});
    expect(set).toHaveBeenCalledWith("policy-phone",{mode:"manual",wifi:false,days:0,limit:0},0);
    expect(deviceBox.children[0].disabled).toBe(false);
    node("#folder").value="Draft";node("fieldset").oninput();
    entry={version:2,value:{...defaults,root:"Phone"}};
    changed();await tick();
    expect(node("#folder").value).toBe("Draft");
    expect(node("#save").disabled).toBe(true);
    expect(node("#warning").textContent).toContain("其他设备");
    node("#reload").onclick();await tick();
    expect(node("#folder").value).toBe("Phone");
    node("#auto").checked=true;node("fieldset").oninput();
    await node("#rules-form").onsubmit({preventDefault(){}});
    await tick();
    expect(set).toHaveBeenCalledWith("rules",{...defaults,root:"Phone",auto:true,hideFolder:false},2);
  }finally{vi.unstubAllGlobals()}
});
