export const types = {
  Images: "图片", Videos: "视频", Audio: "音频", Documents: "文档", Archives: "压缩包", Others: "其他"
};
export type Kind = keyof typeof types;
const formats: Record<Kind,string> = {
  Images:"png apng jpg jpeg gif bmp svg webp avif heic heif tif tiff ico",
  Videos:"mp4 webm mkv mov avi m4v mpg mpeg ogv 3gp",
  Audio:"mp3 m4a wav flac ogg oga aac opus weba aiff amr",
  Documents:"pdf doc docx xls xlsx ppt pptx csv rtf epub odt ods odp pages numbers",
  Archives:"zip rar tar gz tgz bz2 xz 7z zst",
  Others:"psd ai eps sketch fig xmind mindmap drawio stl obj glb gpx vcf ics"
};
const extensions = new Map<string,Kind>();
for(const kind of Object.keys(types) as Kind[]) {
  for(const ext of formats[kind].split(" ")) extensions.set(ext,kind);
}
export const naming = {original:"保留原名",time:"时间戳",note:"引用笔记名 + 序号",date:"日期 + 随机码"};
export type Rules = {root:string; mode:keyof typeof naming; auto:boolean; hideFolder?:boolean; excluded:string[]};
export const defaults:Rules = {root:"Attachments",mode:"original",auto:false,excluded:[]};
export type Asset = {path:string;kind:Kind;size:number;mtime:number;ctime:number;refs:string[]};
export type Move = {from:string;to:string;size:number;mtime:number};
export type Batch = {time:number;moves:Move[]};
export const fold = (s:string)=>s.normalize("NFC").toLowerCase();
export const leaf = (s:string)=>s.split("/").pop()!;
export function safePath(s:unknown):s is string {
  return typeof s==="string" && s.length>0 && s.length<1024 && s.split("/").every(p=>
    !!p && p.trim()===p && !p.startsWith(".") && !p.endsWith(".") &&
    !/[\\:*?"<>|\x00-\x1f]/.test(p) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p));
}
export function validRules(v:unknown):v is Rules {
  const r=v as Rules;
  return !!r && safePath(r.root) && !/^(node_modules|__env|__dir__)(\/|$)/i.test(r.root) && typeof r.auto==="boolean" && (r.hideFolder===undefined||typeof r.hideFolder==="boolean") &&
    typeof r.mode==="string" && Object.hasOwn(naming,r.mode) &&
    Array.isArray(r.excluded) && r.excluded.every(safePath);
}
export function classify(path:string) {
  const name=leaf(path);
  if(!safePath(path)||name.lastIndexOf(".")<1)return;
  return extensions.get(name.split(".").pop()!.toLowerCase());
}
export const inside=(path:string,dir:string)=>fold(path).startsWith(fold(dir)+"/");
export function eligible(path:string,r:Rules){
  return r.excluded.some(d=>inside(path,d)) ? undefined : classify(path);
}
const pad=(n:number)=>String(n).padStart(2,"0");
export function destination(a:Asset,r:Rules,used:Set<string>,random=()=>crypto.getRandomValues(new Uint32Array(1))[0]!.toString(16).padStart(8,"0")){
  const base=leaf(a.path),dot=base.lastIndexOf(".");
  const ext=base.slice(dot),d=new Date(a.ctime||a.mtime);
  const date=d.getFullYear()+pad(d.getMonth()+1)+pad(d.getDate());
  let stem=base.slice(0,dot);
  if(r.mode==="time")stem=date+"-"+pad(d.getHours())+pad(d.getMinutes())+pad(d.getSeconds());
  if(r.mode==="date")stem=date+"-"+random();
  const numbered=r.mode==="note" && !!a.refs.length;
  if(numbered)stem=leaf(a.refs[0]!).replace(/\.[^.]+$/,"").replace(/[\\:*?"<>|]/g,"-").slice(0,90);
  for(let i=numbered?1:0;i<100000;i++){
    const suffix=i?"-"+String(i).padStart(numbered?3:1,"0"):"";
    const to=r.root+"/"+a.kind+"/"+stem+suffix+ext;
    if(!safePath(to))throw Error("目标路径无效，请检查附件目录和文件名");
    if(!used.has(fold(to))){used.add(fold(to));return to}
  }
  throw Error("无法生成唯一文件名");
}
export function plan(assets:Asset[],rules:Rules,occupied:string[]):Move[]{
  if(!validRules(rules))throw Error("请使用仓库内的相对目录");
  const used=new Set(occupied.map(fold));
  return [...assets].sort((a,b)=>a.path.localeCompare(b.path)).flatMap(a=>{
    if(!eligible(a.path,rules)||inside(a.path,rules.root+"/"+a.kind))return [];
    return [{from:a.path,to:destination(a,rules,used),size:a.size,mtime:a.mtime}];
  });
}
export function references(links:Record<string,Record<string,number>>){
  const byTarget=new Map<string,string[]>();
  for(const [source,targets] of Object.entries(links)){
    for(const path of Object.keys(targets)){
      if(!byTarget.has(path))byTarget.set(path,[]);
      byTarget.get(path)!.push(source);
    }
  }
  for(const refs of byTarget.values())refs.sort();
  return byTarget;
}
export function pretty(n:number){
  const i=Math.min(4,Math.floor(Math.log2(Math.max(1,n))/10));
  return (n/1024**i).toFixed(i?1:0)+" "+["B","KB","MB","GB","TB"][i];
}
export async function duplicates(assets:Asset[],read:(a:Asset)=>Promise<ArrayBuffer>,limit:number){
  const sizes=new Map<number,number>(), groups=new Map<string,string[]>();
  let skipped=0;
  for(const a of assets)sizes.set(a.size,(sizes.get(a.size)??0)+1);
  for(const a of assets){
    if(sizes.get(a.size)===1)continue;
    if(a.size>limit){skipped++;continue}
    const data=await read(a);
    const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",data)).join(".");
    if(!groups.has(hash))groups.set(hash,[]);
    groups.get(hash)!.push(a.path);
  }
  return {groups:[...groups.values()].filter(g=>g.length>1),skipped};
}

export function summarize(files:Asset[],rules:Rules){
  const categories=Object.keys(types).map(key=>({kind:key as Kind,count:0,bytes:0}));
  let bytes=0,pending=0,unlinked=0;
  for(const file of files){
    const category=categories.find(c=>c.kind===file.kind)!;
    category.count++;
    category.bytes+=file.size;
    bytes+=file.size;
    if(!file.refs.length)unlinked++;
    if(eligible(file.path,rules)&&!inside(file.path,rules.root+"/"+file.kind))pending++;
  }
  return {count:files.length,bytes,pending,unlinked,categories};
}

// Scope the rule to the explorer and match the whole vault-relative path.
export function explorerStyle(rules:Rules){
  if(!rules.hideFolder||!validRules(rules))return "";
  const path=rules.root.replace(/"/g,'\\"');
  return `.workspace-leaf-content[data-type="file-explorer"] .nav-folder:has(> .nav-folder-title[data-path="${path}" i]){display:none!important}`;
}
