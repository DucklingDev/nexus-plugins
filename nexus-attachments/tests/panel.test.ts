import {it,expect} from "vitest";
import {explorerStyle,defaults,summarize,validRules} from "../src/core";
import {isSummary} from "../src/panel";
it("scopes hiding to the configured folder and allows old rules",()=>{
  expect(explorerStyle(defaults)).toBe("");
  const rules={...defaults,root:"资源/附件 [1]",hideFolder:true};
  expect(explorerStyle(rules)).toContain('[data-type="file-explorer"]');
  expect(explorerStyle(rules)).toContain('[data-path="资源/附件 [1]"');
  expect(explorerStyle({...rules,hideFolder:false})).toBe("");
  expect(validRules({...rules,hideFolder:"false"})).toBe(false);
  expect(explorerStyle({...rules,root:'bad"]'})).toBe("");
});
it("validates device reports including empty vaults",()=>{
  expect(isSummary({at:1,data:summarize([],defaults)})).toBe(true);
  expect(isSummary({at:1,data:{}})).toBe(false);
});
