import {createRoot} from "react-dom/client";
import {RibbonPanel} from "./editor/Panel";

const secret=location.hash.slice(1);
async function api(path:string,init?:RequestInit){
  const response=await fetch(path,{...init,headers:{
    Authorization:"Bearer "+secret,"Content-Type":"application/json"
  }});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||"请从 Obsidian 重新打开网页");
  return data;
}
createRoot(document.getElementById("root")!).render(<>
  <header><div><b>N</b> Nexus Ribbon</div><small>本机连接 · 30 分钟后关闭</small></header>
  <main><RibbonPanel api={api}/></main>
  <footer>在 Obsidian 中保持插件启用。其他设备需连接同一仓库的 Nexus Sync。</footer>
</>);
