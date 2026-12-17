import {initial} from "../src/cache";
import {expect,it} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {Dashboard,Settings} from "../src/ui";
import {defaults} from "../src/core";
import type {Manager} from "../src/manager";

const manager={
  subscribe:()=>()=>{},snapshot:()=>1,
  policy:initial,rules:defaults,history:[],busy:false,
  app:{vault:{adapter:{getResourcePath:(p:string)=>"app://"+p}}},
  scan:()=>({files:[{path:"旧目录/图.jpg",kind:"Images",size:1024,mtime:1,refs:["示例.md"]}],broken:[]})
} as unknown as Manager;
it("renders the attachment dashboard and settings with automation off",()=>{
  const html=renderToStaticMarkup(<Dashboard manager={manager}/>);
  for(const part of ["图.jpg","旧目录","预览整理","未引用","失效链接","1.0 KB","手动整理"])expect(html).toContain(part);
  const rules=renderToStaticMarkup(<Settings manager={manager}/>);
  expect(rules).toContain("Attachments");
  for(const label of ["同步模式","本机附件同步","Wi-Fi","缓存上限","保存本机策略"])expect(rules).not.toContain(label);
  expect(rules).not.toContain('checked=""');
});
