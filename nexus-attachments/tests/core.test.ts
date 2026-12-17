import {it,expect} from "vitest";
import {defaults,plan,duplicates,references,validRules,eligible,classify,destination,type Asset} from "../src/core";

const asset=(path:string):Asset=>({path,kind:classify(path)!,size:3,ctime:1,mtime:1,refs:[]});
it("does not move notes, hidden paths, unknown files or excluded folders",()=>{
  for(const path of ["a.md","a.canvas","a.base","a.js","note.json","x/.git/image.png","../a.jpg","a/.trash/test.pdf","a\\b.jpg","data.db"])
    expect(classify(path)).toBeUndefined();
  expect(eligible("Templates/test.pdf",{...defaults,excluded:["templates"]})).toBeFalsy();
  expect(classify("手绘 1.JPG")).toBe("Images");
  expect(classify("录音.m4a")).toBe("Audio");
  expect(classify("素材.MOV")).toBe("Videos");
});
it("blocks invalid rule paths",()=>{
  for(const root of ["./a","../b","/absolute","files//in","C:/users","a/.obsidian","COM1","", "a/.."])
    expect(validRules({...defaults,root})).toBe(false);
});
it("reserves same-name destinations ignoring case, skips archived files",()=>{
  const files=["a/img.png","b/img.png","Attachments/Images/xyz.png"].map(asset);
  expect(plan(files,defaults,["attachments/images/IMG.PNG"]).map(m=>m.to))
    .toEqual(["Attachments/Images/img-1.png","Attachments/Images/img-2.png"]);
});
it("indexes all referring notes and assigns sequential note names",()=>{
  const refs=references({"folder/B.md":{"x.jpg":2},"交易复盘.md":{"x.jpg":1}});
  expect(refs.get("x.jpg")).toHaveLength(2);
  const files=["x.jpg","y.jpg"].map(path=>({...asset(path),refs:["交易复盘.md"]}));
  expect(plan(files,{...defaults,mode:"note"},[]).map(m=>m.to)).toEqual(["Attachments/Images/交易复盘-001.jpg","Attachments/Images/交易复盘-002.jpg"]);
  expect(destination(asset("x.jpg"),{...defaults,mode:"date"},new Set(),()=>"abc")).toMatch(/\d{8}-abc.jpg$/);
  expect(destination(asset("x.jpg"),{...defaults,mode:"time"},new Set())).toMatch(/\d{8}-\d{6}.jpg$/);
});
it("requires matching content, not just file size, for duplicate groups",async()=>{
  const files=["a.mp3","b.mp3","c.mp3"].map(asset);
  const read=async(a:Asset)=>new TextEncoder().encode(a.path==="c.mp3"?"xyz":"abc").buffer;
  expect((await duplicates(files,read,4)).groups).toEqual([["a.mp3","b.mp3"]]);
  expect((await duplicates(files,read,2)).skipped).toBe(3);
});
