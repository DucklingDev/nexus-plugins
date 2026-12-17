import {it,expect,vi,afterEach} from "vitest";
import {eviction,initial,resolveAsset,validPolicy,type CacheFile} from "../src/cache";
import {Manager} from "../src/manager";

const files=["a/p.jpg","b/p.jpg","a/with space.png","a/manual.pdf"].map(path=>({path,size:1048576,deferred:true}));
afterEach(()=>vi.unstubAllGlobals());
it("resolves only unambiguous vault assets",()=>{
 expect(resolveAsset("p.jpg","a/x.md",files)?.path).toBe("a/p.jpg");
 expect(resolveAsset("p.jpg","x.md",files)).toBeUndefined();
 expect(resolveAsset("../a/with%20space.png#page=1","b/x.md",files)?.path).toBe("a/with space.png");
 expect(resolveAsset("https://external/p.jpg","x.md",files)).toBeUndefined();
 expect(validPolicy({...initial,days:-1})).toBe(false);
});
it("only evicts downloaded caches, oldest first, skipping pins and recent access",()=>{
 const now=10*86400000;
 const entries:CacheFile[]=files.map((f,i)=>({...f,cachedAt:i+1,deferred:false}));
 entries.push({path:"authored.png",deferred:false,size:5000000});
 const policy={...initial,mode:"lazy" as const,limit:3};
 expect(eviction(entries,policy,{"a/p.jpg":now},new Set(["b/p.jpg"]),now)).toEqual(["a/with space.png"]);
 expect(eviction(entries,{...initial,mode:"manual",days:1},{"a/p.jpg":now},new Set(["b/p.jpg"]),now)).toEqual(["a/with space.png","a/manual.pdf"]);
 expect(eviction(entries,{...policy,mode:"full"},{},new Set(),now)).toEqual([]);
});
it("binds before connection, loads only images on demand, respects Wi-Fi and manual mode",async()=>{
 const data=new Map<string,unknown>();
 const note={path:"a/x.md",extension:"md"};
 const app={vault:{configDir:".obsidian"},workspace:{getActiveFile:()=>note},
   metadataCache:{getFileCache:()=>({embeds:[{link:"p.jpg"},{link:"manual.pdf"}]}),getFirstLinkpathDest:()=>null},
   loadLocalStorage:(key:string)=>data.get(key),saveLocalStorage:(key:string,v:unknown)=>data.set(key,v)};
 const manager=new Manager(app as never);
 let policy!:(path:string)=>boolean;
 const unregister=vi.fn(),download=vi.fn();
 let remote={...initial,mode:"lazy",wifi:true};
 const listeners=new Map<string,Function>();
 const sdk={auth:{getDeviceId:()=>"phone"},events:{on:(name:string,fn:Function)=>{listeners.set(name,fn);return ()=>{}}},storage:{set:vi.fn(),get:async(_:string,key:string)=>key==="policy-phone"?remote:null},
  fileCache:{list:async()=>files,download,register:(fn:typeof policy)=>{policy=fn;return unregister}}};
 vi.stubGlobal("window",{__NEXUS_SDK__:sdk,setTimeout:()=>0});
 vi.stubGlobal("navigator",{connection:{type:"cellular"}});

 manager.bindCache();expect(policy("p.jpg")).toBe(true);expect(policy("note.md")).toBe(false);
 await manager.refresh();
 expect(manager.policy.mode).toBe("full");
 listeners.get("sync:complete")!();
 await new Promise(resolve=>setImmediate(resolve));
 expect(manager.policy).toEqual(remote);
 await manager.loadNote(note as never);expect(download).not.toHaveBeenCalled();
 vi.stubGlobal("navigator",{connection:{type:"wifi"}});
 await manager.loadNote(note as never);expect(download).toHaveBeenCalledWith("a/p.jpg");
 remote={...initial,mode:"manual"};
 listeners.get("storage:changed")!({namespace:"nexus-attachments",key:"policy-phone"});
 await new Promise(resolve=>setImmediate(resolve));
 expect(manager.policy.mode).toBe("manual");
 await manager.loadNote(note as never);expect(download).toHaveBeenCalledTimes(1);
 expect(sdk.storage.set).not.toHaveBeenCalled();
 manager.destroy();expect(unregister).toHaveBeenCalled();
});
