import type {Server, IncomingMessage, ServerResponse} from "node:http";
import {validLayout, type Layout} from "./editor/model";

declare const __WEB_JS__: string;
declare const __WEB_CSS__: string;

export interface RibbonStorage {
  list(): Promise<{key:string;value:unknown}[]>;
  get(key:string):Promise<unknown>;
  set(key:string,layout:Layout):Promise<void>;
}

const scope=/^(global|desktop|mobile|device-[a-zA-Z0-9._-]+)$/;
const catalog=/^catalog-[a-zA-Z0-9._-]+$/;
const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nexus Ribbon · 工具栏管理</title><link rel="stylesheet" href="/style.css"></head>
<body><div id="root"></div><script src="/app.js"></script></body></html>`;

export function createLayoutAPI(storage:RibbonStorage){
  // Each browser edit is conditional on the layout it originally loaded.
  // Serialize local submissions so two tabs cannot both pass the check.
  let writes=Promise.resolve();
  return {
    async read(){
      return Object.fromEntries((await storage.list())
        .filter(({key})=>scope.test(key)||catalog.test(key))
        .map(({key,value})=>[key,{value}]));
    },
    write(input:unknown){
      const task=writes.then(async()=>{
        const data=input as {key:string;value:Layout;previous:unknown};
        if(!data||typeof data.key!=="string"||!scope.test(data.key)||!validLayout(data.value))
          throw Error("无效的工具栏布局");
        const current=await storage.get(data.key);
        if(JSON.stringify(current??null)!==JSON.stringify(data.previous??null))
          throw Error("配置已变更，请刷新后再编辑");
        await storage.set(data.key,data.value);
        return {value:data.value};
      });
      writes=task.then(()=>{},()=>{});
      return task;
    }
  };
}

export class LocalEditor {
  private server?:Server;
  private timer?:ReturnType<typeof setTimeout>;
  stop(){
    clearTimeout(this.timer);
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server=undefined;
  }

  async start(storage:RibbonStorage, http:Pick<typeof import("node:http"),"createServer">=require("node:http")){
    this.stop();
    // Loaded only on desktop, when explicitly requested.

    const secret=crypto.randomUUID()+crypto.randomUUID();
    const api=createLayoutAPI(storage);
    let host="";
    const handle=async(req:IncomingMessage,res:ServerResponse)=>{
      res.setHeader("Cache-Control","no-store");
      res.setHeader("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
      res.setHeader("Referrer-Policy","no-referrer");
      res.setHeader("X-Content-Type-Options","nosniff");
      const send=(code:number,type:string,body:string)=>{
        res.writeHead(code,{"Content-Type":type+"; charset=utf-8"});
        res.end(body);
      };
      const json=(code:number,data:unknown)=>send(code,"application/json",JSON.stringify(data));
      if(!host||req.headers.host!==host|| (req.headers.origin&&req.headers.origin!=="http://"+host))
        return json(403,{error:"无效来源"});
      if(req.method==="GET"){
        if(req.url==="/")return send(200,"text/html",html);
        if(req.url==="/app.js")return send(200,"text/javascript",__WEB_JS__);
        if(req.url==="/style.css")return send(200,"text/css",__WEB_CSS__);
      }
      if(req.url!=="/layouts"||req.headers.authorization!=="Bearer "+secret)
        return json(403,{error:"请从 Obsidian 重新打开网页"});
      if(req.method==="GET")return json(200,await api.read());
      if(req.method!=="PUT"||req.headers.origin!=="http://"+host)return json(403,{error:"无效请求"});
      const chunks:Buffer[]=[];
      let size=0;
      for await(const chunk of req){
        size+=chunk.length;
        if(size>1024*1024)return json(413,{error:"布局太大"});
        chunks.push(chunk);
      }
      try{return json(200,await api.write(JSON.parse(Buffer.concat(chunks).toString())))}
      catch(e){return json(409,{error:e instanceof Error?e.message:"保存失败"})}
    };
    const server=this.server=http.createServer((req,res)=>{
      void handle(req,res).catch(()=>{res.statusCode=500;res.end(JSON.stringify({error:"无法读取本地配置"}))});
    });
    await new Promise<void>((resolve,reject)=>{
      server.once("error",reject);
      server.listen(0,"127.0.0.1",resolve);
    });
    const address=server.address();
    if(!address||typeof address==="string"||this.server!==server){
      server.close();throw Error("本地编辑器未启动");
    }
    host="127.0.0.1:"+address.port;
    this.timer=setTimeout(()=>this.stop(),30*60*1000);
    return "http://"+host+"/#"+secret;
  }
}
