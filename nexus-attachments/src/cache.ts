import {classify,fold,leaf} from "./core";

export type CacheFile={path:string;size:number;deferred:boolean;cachedAt?:number};
export type CacheAPI={
  register(fn:(path:string)=>boolean):()=>void;
  list():Promise<CacheFile[]>;
  download(path:string):Promise<void>;
  release(paths:string[]):Promise<string[]>;
};
export const modes={full:"全量同步",lazy:"按需同步",manual:"仅手动下载"};
export type Policy={mode:keyof typeof modes;wifi:boolean;days:number;limit:number};
export const initial:Policy={mode:"full",wifi:false,days:0,limit:0};
export function validPolicy(p:unknown):p is Policy{
  const v=p as Policy;
  return !!v&&typeof v.mode==="string"&&Object.hasOwn(modes,v.mode)&&typeof v.wifi==="boolean"&&
    [v.days,v.limit].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1000000);
}
export function resolveAsset(link:string,note:string,files:CacheFile[]){
  let target=link.split("#")[0]!.split("|")[0]!;
  try{target=decodeURIComponent(target)}catch{return}
  if(!classify(leaf(target))||target.includes("://"))return;
  const parts=note.split("/").slice(0,-1);
  for(const part of target.split("/")){
    if(part===".."){if(!parts.length)return;parts.pop()}
    else if(part&&part!==".")parts.push(part);
  }
  const direct=target.replace(/^\//,"");
  const choices=target.startsWith("/")?[direct]:[parts.join("/"),direct];
  for(const path of choices){
    const hit=files.find(f=>f.path===path);
    if(hit)return hit;
  }
  const matches=files.filter(f=>fold(f.path)===fold(direct)||fold(f.path).endsWith("/"+fold(direct)));
  return matches.length===1?matches[0]:undefined;
}
export function eviction(files:CacheFile[],policy:Policy,used:Record<string,number>,pins:Set<string>,now:number){
  if(policy.mode==="full"||(!policy.limit&&!policy.days))return [];
  const candidates=files.filter(f=>!f.deferred&&f.cachedAt);
  let total=candidates.reduce((n,f)=>n+f.size,0);
  const access=(f:CacheFile)=>Math.max(f.cachedAt!,used[f.path]??0);
  const paths:string[]=[];
  for(const file of candidates.sort((a,b)=>access(a)-access(b))){
    if(pins.has(file.path)||now-access(file)<60000)continue;
    if((policy.days&&now-access(file)>=policy.days*86400000)||(policy.limit&&total>policy.limit*1048576)){
      paths.push(file.path);total-=file.size;
    }
  }
  return paths;
}
