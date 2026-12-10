import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import axe from "axe-core";
import {mkdtempSync,writeFileSync,rmSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {indexWorkspace,readIndexedSource} from "@codeflow/core";
import {startServer} from "@codeflow/server";
import {persistentViews} from "../cli/dist/view-store.js";

const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-a11y-"))),cache=realpathSync(mkdtempSync(join(tmpdir(),"atlas-a11y-cache-")));
let server,browser;
try{
  writeFileSync(join(root,"api.ts"),"import express from 'express'; const app=express(); function save(){return 1;} function createOrder(){save();} app.post('/orders',createOrder);");
  const graph=indexWorkspace(root),persistence=persistentViews(root,cache);
  server=await startServer(graph,{workspaceName:"Accessibility demo",readSource:s=>readIndexedSource(root,s),views:persistence,
    preferences:{read:persistence.readPreferences,save:persistence.savePreferences}});
  browser=await chromium.launch({channel:process.env.ATLAS_BROWSER_CHANNEL||"msedge",headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:"reduce"});
  await page.goto(server.launchUrl);
  await page.getByRole("heading",{name:"POST /orders",exact:true}).first().waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:10000});
  // evaluate via Playwright, not by weakening the app's CSP or adding runtime assets.
  await page.evaluate(axe.source);
  const failures=[];
  async function audit(name){
    const result=await page.evaluate(async()=>window.axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}}));
    const violations=result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));
    console.log(JSON.stringify({case:name,passes:result.passes.length,incomplete:result.incomplete.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),violations}));
    if(violations.length)failures.push(name);
  }
  await audit("dark-default");
  await page.getByText("Saved views & export",{exact:true}).click();
  await page.getByText("Preferences",{exact:true}).click();
  await audit("dark-expanded-settings");
  await page.getByText("Preferences",{exact:true}).click();
  await page.getByText("Saved views & export",{exact:true}).click();
  await page.getByRole("button",{name:"Toggle color theme"}).click();
  await page.waitForFunction(()=>document.documentElement.dataset.theme==="light");
  await audit("light-default");
  await page.getByRole("button",{name:"View code",exact:true}).click();
  await page.getByLabel("Source code").waitFor();
  await page.locator("#graph-text summary").click();
  await audit("light-source-and-text-alternative");
  await page.setViewportSize({width:390,height:844});
  await audit("light-mobile");
  assert.deepEqual(failures,[],"Automated accessibility violations");
}finally{await browser?.close();await server?.close();rmSync(root,{recursive:true,force:true});rmSync(cache,{recursive:true,force:true});}
