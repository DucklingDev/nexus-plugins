import {expect,it} from "vitest";
import {createLayoutAPI} from "../src/bridge";
import {LocalEditor} from "../src/bridge";

function storage(){
  const values=new Map<string,unknown>([["catalog-mac",{device:"mac"}],["ignored",42]]);
  return {
    list:async()=>Array.from(values,([key,value])=>({key,value})),
    get:async(key:string)=>values.get(key),
    set:async(key:string,value:unknown)=>{values.set(key,value)}
  };
}
const edit={key:"mobile",previous:null,value:{rows:[{id:"search",hidden:true}]}};
it("exposes only Ribbon layouts and catalogs and rejects invalid keys",async()=>{
  const api=createLayoutAPI(storage());
  expect(Object.keys(await api.read())).toEqual(["catalog-mac"]);
  for(const key of ["catalog-mac","../other","device-","unknown"])
    await expect(api.write({...edit,key})).rejects.toThrow();
  await expect(api.write({...edit,value:{rows:[{}]}})).rejects.toThrow();
});
it("prevents stale tabs overwriting a newer save",async()=>{
  const api=createLayoutAPI(storage());
  const results=await Promise.allSettled([api.write(edit),api.write(edit)]);
  expect(results.map(r=>r.status)).toEqual(["fulfilled","rejected"]);
  expect((await api.read()).mobile?.value).toEqual(edit.value);
  await api.write({key:"mobile",previous:edit.value,value:{rows:[]}});
});
it.runIf(process.env.RIBBON_HTTP_TEST==="1")("serves only the authenticated local session",async()=>{
  const server=new LocalEditor();
  try{
    const url=new URL(await server.start(storage()));
    const endpoint=url.origin+"/layouts";
    const headers={Authorization:"Bearer "+url.hash.slice(1)};
    expect((await fetch(endpoint)).status).toBe(403);
    expect((await fetch(endpoint,{headers})).status).toBe(200);
    expect((await fetch(endpoint,{method:"PUT",headers:{...headers,Origin:"https://example.org"},body:JSON.stringify(edit)})).status).toBe(403);
    expect((await fetch(endpoint,{method:"PUT",headers:{...headers,Origin:url.origin},body:JSON.stringify(edit)})).status).toBe(200);
  }finally{server.stop()}
});

it("handles actual browser requests in memory without binding a network port",async()=>{
  const host="127.0.0.1:50000";
  let handle;
  const stub={
    once(){},listen(_port,_address,ready){ready()},
    address:()=>({port:50000}),close(){}
  };
  const editor=new LocalEditor();
  try{
    const url=new URL(await editor.start(storage(),{createServer(fn){handle=fn;return stub}}));
    const request=(method:string,token:string,origin=url.origin,body=edit)=>new Promise(resolve=>{
      const req={headers:{host,origin,authorization:"Bearer "+token},method,url:"/layouts",
        async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body))}
      };
      let status=0;
      handle(req,{setHeader(){},writeHead(code){status=code},end(text){resolve({status,data:JSON.parse(text)})}});
    });
    const token=url.hash.slice(1);
    expect(await request("GET","wrong")).toMatchObject({status:403});
    expect(await request("PUT",token,"https://example.org")).toMatchObject({status:403});
    expect(await request("PUT",token)).toMatchObject({status:200});
    expect(await request("PUT",token)).toMatchObject({status:409});
    expect(await request("GET",token)).toMatchObject({status:200,data:{mobile:{value:edit.value}}});
  }finally{editor.stop()}
});
