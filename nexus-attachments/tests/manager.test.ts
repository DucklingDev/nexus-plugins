import {beforeEach,afterEach,it,expect,vi} from "vitest";
import * as fs from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,relative} from "node:path";
import {Manager} from "../src/manager";
import {defaults} from "../src/core";
import {reversed} from "../src/moves";

let root:string;
beforeEach(()=>{root=fs.mkdtempSync(join(tmpdir(),"nxa-test-"))});
afterEach(()=>{vi.unstubAllGlobals();fs.rmSync(root,{recursive:true,force:true})});
function fixture(){
  const disk=(path:string)=>join(root,path);
  const write=(path:string,value:string)=>{
    fs.mkdirSync(dirname(disk(path)),{recursive:true});
    fs.writeFileSync(disk(path),value);
  };
  const file=(path:string)=>{
    if(!fs.existsSync(disk(path)))return null;
    const s=fs.statSync(disk(path));
    return s.isFile()?{path,stat:{mtime:s.mtimeMs,ctime:s.ctimeMs,size:s.size}}:null;
  };
  const all=()=>fs.readdirSync(root,{recursive:true,encoding:"utf8"}).map(p=>({path:p}));
  const local=new Map<string,unknown>();
  const vault={
    configDir:".obsidian",getConfig:()=>true,
    getFiles:()=>all().map(f=>file(f.path)).filter(Boolean),
    getAllLoadedFiles:all,getFileByPath:file,
    getFolderByPath:(path:string)=>fs.existsSync(disk(path))&&fs.statSync(disk(path)).isDirectory()?
      {children:fs.readdirSync(disk(path)).map(p=>({path:path+"/"+p}))}:null,
    getAbstractFileByPath:(path:string)=>fs.existsSync(disk(path)),
    adapter:{exists:async(path:string)=>fs.existsSync(disk(path))},
    createFolder:async(path:string)=>{fs.mkdirSync(disk(path))},
    getAvailablePathForAttachments:async(stem:string,ext:string)=>stem+"."+ext,
    readBinary:async(f:{path:string})=>Uint8Array.from(fs.readFileSync(disk(f.path))).buffer
  };
  const renameFile=vi.fn(async(f:{path:string},to:string)=>{
    if(fs.existsSync(disk(to)))throw Error("collision");
    fs.renameSync(disk(f.path),disk(to));
  });
  const app={vault,fileManager:{renameFile},metadataCache:{resolvedLinks:{"笔记.md":{"a.jpg":1}},unresolvedLinks:{"笔记.md":{"lost.pdf":1,"note":1}}},
    loadLocalStorage:(k:string)=>structuredClone(local.get(k)),
    saveLocalStorage:(k:string,v:unknown)=>local.set(k,structuredClone(v))};
  const make=()=>new Manager(app as never);
  return {write,disk,make,m:make(),vault,renameFile};
}
it("scans without mutation, moves via fileManager and rolls back after reopening",async()=>{
  const {write,disk,make,m,renameFile}=fixture();
  write("a.jpg","image");write("old/b.pdf","book");write("笔记.md","![[a.jpg]]");
  const scan=m.scan();
  expect(scan.broken).toEqual([{source:"笔记.md",path:"lost.pdf"}]);
  expect(scan.files.find(a=>a.path==="a.jpg")?.refs).toEqual(["笔记.md"]);
  const moves=m.preview(scan.files);
  expect(moves).toHaveLength(2);
  expect(fs.existsSync(disk("Attachments"))).toBe(false);
  await m.move(moves);
  expect(renameFile).toHaveBeenCalledTimes(2);
  expect(fs.readFileSync(disk("Attachments/Images/a.jpg"),"utf8")).toBe("image");
  expect(m.preview(m.scan().files)).toEqual([]);
  const reopened=make();
  await reopened.move(reversed(reopened.history[0]!.moves),true);
  expect(reopened.history).toHaveLength(0);
  expect(fs.readFileSync(disk("old/b.pdf"),"utf8")).toBe("book");
});
it("aborts the whole plan before touching files on a stale preview",async()=>{
  const {write,m,renameFile}=fixture();
  write("a.jpg","a");write("b.jpg","b");
  const moves=m.preview(m.scan().files);
  write("b.jpg","version-two");
  await expect(m.move(moves)).rejects.toThrow("变化");
  expect(renameFile).not.toHaveBeenCalled();
});
it("will not overwrite an existing file when undoing",async()=>{
  const {m,write,disk}=fixture();
  write("a.jpg","one");
  await m.move(m.preview(m.scan().files));
  write("a.jpg","two");
  await expect(m.move(reversed(m.history[0]!.moves),true)).rejects.toThrow("目标已存在");
  expect(fs.readFileSync(disk("a.jpg"),"utf8")).toBe("two");
  expect(fs.readFileSync(disk("Attachments/Images/a.jpg"),"utf8")).toBe("one");
});
it("journals completed moves if the next rename fails",async()=>{
  const {m,make,write,renameFile}=fixture();
  write("a.jpg","one");write("b.jpg","two");
  const original=renameFile.getMockImplementation()!;
  renameFile.mockImplementationOnce(original).mockRejectedValueOnce(Error("interrupted"));
  await expect(m.move(m.preview(m.scan().files))).rejects.toThrow("interrupted");
  const other=make();
  expect(other.history[0]?.moves).toHaveLength(1);
  await other.move(reversed(other.history[0]!.moves),true);
  expect(other.scan().files.map(a=>a.path).sort()).toEqual(["a.jpg","b.jpg"]);
});
it("leaves link preferences unchanged and refuses unsafe moves",async()=>{
  const {m,write,vault,renameFile}=fixture();
  write("a.jpg","one");
  vault.getConfig=()=>false;
  await expect(m.move(m.preview(m.scan().files))).rejects.toThrow("自动更新内部链接");
  expect(renameFile).not.toHaveBeenCalled();
});
it("allocates distinct paths for simultaneous imports, restores the hook on unload",async()=>{
  const {m,vault}=fixture();
  const original=vault.getAvailablePathForAttachments;
  m.install();
  expect(await vault.getAvailablePathForAttachments("a","png")).toBe("a.png");
  await m.save({...defaults,auto:true});
  const paths=await Promise.all([1,2,3].map(()=>vault.getAvailablePathForAttachments("a","png")));
  expect(new Set(paths).size).toBe(3);
  expect(paths[0]).toBe("Attachments/Images/a.png");
  expect(await vault.getAvailablePathForAttachments("x","md")).toBe("x.md");
  m.destroy();
  expect(vault.getAvailablePathForAttachments).toBe(original);
});
it("only shares rules through Nexus SDK and rejects remote path traversal",async()=>{
  const {m,write,renameFile}=fixture();
  write("old.jpg","data");
  const off=vi.fn();
  const sdk={auth:{getDeviceId:()=>"mac"},storage:{get:vi.fn().mockResolvedValueOnce({...defaults,root:"../x"}).mockResolvedValue({...defaults,root:"Shared",auto:true}),set:vi.fn()},events:{on:()=>off}};
  vi.stubGlobal("window",{__NEXUS_SDK__:sdk});
  await m.refresh();expect(m.rules).toEqual(defaults);
  await m.refresh();expect(m.rules.root).toBe("Shared");
  await m.save(defaults);
  expect(sdk.storage.set).toHaveBeenCalledWith("nexus-attachments","rules",defaults);
  expect(renameFile).not.toHaveBeenCalled();
  m.destroy();expect(off).toHaveBeenCalled();
});
it("preserves remaining undo steps on interruption and retries only those steps",async()=>{
  const {m,make,write,renameFile}=fixture();
  write("a.jpg","a");write("b.jpg","b");write("c.jpg","c");
  await m.move(m.preview(m.scan().files));
  const original=renameFile.getMockImplementation()!;
  renameFile.mockImplementationOnce(original).mockRejectedValueOnce(Error("suspended"));
  await expect(m.move(reversed(m.history[0]!.moves),true)).rejects.toThrow("suspended");
  const reopened=make();
  expect(reopened.history[0]?.moves).toHaveLength(2);
  await reopened.move(reversed(reopened.history[0]!.moves),true);
  expect(reopened.scan().files.map(a=>a.path).sort()).toEqual(["a.jpg","b.jpg","c.jpg"]);
});
it("does not take over imported files in an excluded note folder",async()=>{
  const {m,vault}=fixture();
  await m.save({...defaults,auto:true,excluded:["Personal"]});
  m.install();
  expect(await vault.getAvailablePathForAttachments("snap","jpg",{path:"Personal/test.md"})).toBe("snap.jpg");
  await expect(m.save({...defaults,root:".obsidian"})).rejects.toThrow();
  m.destroy();
});
it("reads legacy rules until a console rule arrives and applies it to the next mobile import",async()=>{
  const {m,vault,renameFile}=fixture();
  let shared:unknown=null;
  const get=vi.fn(async(ns:string)=>ns==="attachments"?{...defaults,root:"Legacy"}:shared);
  const sdk={auth:{getDeviceId:()=>"phone"},storage:{get,set:vi.fn()},events:{on:()=>()=>{}}};
  vi.stubGlobal("window",{__NEXUS_SDK__:sdk});
  m.install();
  await m.refresh();
  expect(m.rules.root).toBe("Legacy");
  shared={...defaults,root:"资源",auto:true};
  await m.refresh();
  expect(await vault.getAvailablePathForAttachments("snap","jpg")).toBe("资源/Images/snap.jpg");
  shared={...defaults,root:"__env/global"};
  await m.refresh();
  expect(m.rules.root).toBe("资源");
  expect(renameFile).not.toHaveBeenCalled();
  m.destroy();
});
it("reports changed totals and unlinked items without leaking referenced paths",async()=>{
  const {m,write}=fixture();
  write("Private/unlinked.jpg","data");
  write("a.jpg","used");
  let last:unknown=null;
  const set=vi.fn(async(_ns:string,_key:string,value:unknown)=>{last=value});
  const sdk={auth:{getDeviceId:()=>"phone"},storage:{get:async(_ns:string,key:string)=>key==="summary-phone"?last:null,set},events:{on:()=>()=>{}}};
  vi.stubGlobal("window",{__NEXUS_SDK__:sdk});
  await m.refresh();await m.report();await m.report();
  expect(set).toHaveBeenCalledTimes(1);
  expect(last).toMatchObject({
    data:{
      count:2,bytes:8,pending:2,unlinked:1,
      unlinkedItems:[{path:"Private/unlinked.jpg",kind:"Images",size:4}]
    }
  });
  expect(JSON.stringify(last)).not.toContain("a.jpg");
  write("Attachments/Documents/test.pdf","abc");
  await m.report();
  expect(set).toHaveBeenCalledTimes(2);
  expect(last).toMatchObject({data:{count:3,bytes:11,pending:2,unlinked:2}});
  m.destroy();
});
it("recognizes frontmatter media paths and Nexus Inbox profile images as referenced attachments",()=>{
  const {m,write}=fixture();
  const momentPath="Nexus/Inbox/Moments/2026/12/2026-12-17-001.md";
  const imgPath="Nexus/Inbox/Attachments/2026/12/uuid-1/01.jpg";
  const coverPath="Nexus/Inbox/Profile/cover-123.webp";
  const avatarPath="Nexus/Inbox/Profile/avatar-456.webp";
  write(momentPath,"---\nnexus_type: inbox-moment\n---\nhello");
  write(imgPath,"img");
  write(coverPath,"cover");
  write(avatarPath,"avatar");
  (m.app.metadataCache as unknown as {getFileCache:(f:{path:string})=>unknown}).getFileCache=(f)=>
    f.path===momentPath?{frontmatter:{nexus_type:"inbox-moment",media:[imgPath]}}:null;
  (m.app as unknown as {plugins:unknown}).plugins={plugins:{"nexus-inbox":{settings:{coverImagePath:coverPath,avatarImagePath:avatarPath}}}};
  const scanned=m.scan();
  expect(scanned.files.find(a=>a.path===imgPath)?.refs).toEqual([momentPath]);
  expect(scanned.files.find(a=>a.path===coverPath)?.refs).toEqual(["Nexus Inbox"]);
  expect(scanned.files.find(a=>a.path===avatarPath)?.refs).toEqual(["Nexus Inbox"]);
});
