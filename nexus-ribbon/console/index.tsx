import {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {RibbonPanel} from "./Panel";
import "./theme.css";

declare const NexusConsole:{
  context():Promise<{theme:string;vault:string}>;
  list():Promise<unknown>;
  set(key:string,value:unknown,version:number):Promise<unknown>;
  onChange(cb:()=>void):()=>void;
};

async function api(_path:string,options?:RequestInit){
  if(options?.method==="PUT"){
    const {key,value,version}=JSON.parse(String(options.body));
    return NexusConsole.set(key,value,version);
  }
  return NexusConsole.list();
}
function Page(){
  const [vault,setVault]=useState("");
  const [revision,tick]=useState(0);
  useEffect(()=>{
    async function refresh(){
      const data=await NexusConsole.context();
      document.documentElement.dataset.theme=data.theme;
      setVault(data.vault);
      tick(n=>n+1);
    }
    void refresh();
    return NexusConsole.onChange(refresh);
  },[]);
  return vault?<RibbonPanel api={api} vault={vault} revision={revision}/>:<p>正在连接 Nexus…</p>;
}
createRoot(document.getElementById("root")!).render(<Page/>);
