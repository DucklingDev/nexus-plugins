import {classify,fold,safePath,type Move,type Batch} from "./core";

export type Port={
  stat:(path:string)=>{mtime:number;size:number}|undefined;
  exists:(path:string)=>Promise<boolean>;
  mkdir:(path:string)=>Promise<void>;
  rename:(from:string,to:string)=>Promise<void>;
};
export function reversed(moves:Move[]){
  return moves.slice().reverse().map(m=>({...m,from:m.to,to:m.from}));
}
export async function validate(port:Port,m:Move){
  if(!safePath(m.from)||!safePath(m.to)||!classify(m.from)||classify(m.from)!==classify(m.to))
    throw Error("不支持的路径或附件类型");
  const file=port.stat(m.from);
  if(!file||file.size!==m.size||file.mtime!==m.mtime)throw Error("源文件已变化，请重新扫描："+m.from);
  if(await port.exists(m.to))throw Error("目标已存在，已停止以防覆盖："+m.to);
}
export async function execute(port:Port,moves:Move[],record:(batch:Batch)=>void,progress:(n:number)=>void){
  const targets=new Set<string>();
  for(const m of moves){
    await validate(port,m);
    if(targets.has(fold(m.to)))throw Error("目标路径重复");
    targets.add(fold(m.to));
  }
  const batch:Batch={time:Date.now(),moves:[]};
  for(const m of moves){
    const parent=m.to.split("/").slice(0,-1).join("/");
    if(parent)await port.mkdir(parent);
    await validate(port,m);
    // Persist the intent before moving so an interrupted rename is recoverable.
    batch.moves.push({...m});
    record(batch);
    try{await port.rename(m.from,m.to)}
    catch(err){
      if(port.stat(m.from)&&!port.stat(m.to)){batch.moves.pop();record(batch)}
      throw err;
    }
    const current=port.stat(m.to);
    if(!current||current.size!==m.size)throw Error("无法确认移动结果："+m.to);
    batch.moves.at(-1)!.mtime=current.mtime;
    record(batch);
    progress(batch.moves.length);
  }
}
