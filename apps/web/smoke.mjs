import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {mkdtempSync,writeFileSync,rmSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {indexWorkspace,readIndexedSource} from "@codeflow/core";
import {startServer} from "@codeflow/server";

const repo=realpathSync(mkdtempSync(join(tmpdir(),"atlas-ui-smoke-")));
let server,browser;
try{
  writeFileSync(join(repo,"api.ts"),"import express from 'express'; const app=express(); function save(){return 1;} function createOrder(){save();} app.post('/orders',createOrder);");
  const graph=indexWorkspace(repo);
  assert.equal(graph.snapshot.status,"complete",JSON.stringify(graph.diagnostics));
  server=await startServer(graph,{workspaceName:"Orders demo",readSource:s=>readIndexedSource(repo,s)});
  browser=await chromium.launch({channel:process.env.ATLAS_BROWSER_CHANNEL||"msedge",headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:720}});
  const errors=[],external=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(!r.url().startsWith(server.origin+"/")&&!r.url().startsWith("data:"))external.push(r.url());});
  await page.goto(server.launchUrl);
  await page.getByRole("heading",{name:"POST /orders",exact:true}).first().waitFor();
  await page.locator(".react-flow__node").first().waitFor();
  assert.ok(!new URL(page.url()).hash,"bootstrap fragment removed");
  assert.equal(await page.locator(".react-flow__node").count(),3);
  await page.getByLabel("Search symbols").fill("createOrder");
  await page.getByRole("button",{name:"Go",exact:true}).click();
  await page.locator(".result").filter({hasText:"createOrder"}).click();
  await page.locator(".graph-footer").getByText("2 nodes · 1 edges",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Toggle color theme"}).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"),"light");
  await page.setViewportSize({width:1920,height:1080});
  await page.reload();
  await page.locator(".react-flow__node").first().waitFor();
  const verifyFit=async()=>{
    await page.waitForFunction(()=>{
      const canvas=document.querySelector(".canvas").getBoundingClientRect();
      return [...document.querySelectorAll(".react-flow__node")].every(n=>{
        const b=n.getBoundingClientRect();return b.width>0&&b.left>=canvas.left-2&&b.right<=canvas.right+2&&b.top>=canvas.top-2&&b.bottom<=canvas.bottom+2;
      });
    },{},{timeout:10000});
  };
  await verifyFit();
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.setViewportSize({width:1280,height:720});
  try{await verifyFit();}catch(e){
    console.log(JSON.stringify(await page.evaluate(()=>{
      const box=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};};
      return {canvas:box(document.querySelector(".canvas")),viewport:document.querySelector(".react-flow__viewport")?.getAttribute("style"),nodes:[...document.querySelectorAll(".react-flow__node")].map(n=>({box:box(n),style:n.getAttribute("style")})),window:[innerWidth,innerHeight]};
    })));
    throw e;
  }
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(JSON.stringify({browser:"installed Chromium",routeNodes:3,searchNodes:2,sessionReload:true,lightMode:true,mobileNoHorizontalOverflow:true,errors,externalRequests:external.length}));
  if(process.env.ATLAS_SMOKE_SCREENSHOTS){
    await page.setViewportSize({width:1280,height:720});
    await page.screenshot({path:join(process.env.ATLAS_SMOKE_SCREENSHOTS,"atlas-1280.png"),fullPage:true});
    await page.setViewportSize({width:1920,height:1080});
    await verifyFit();
    await page.screenshot({path:join(process.env.ATLAS_SMOKE_SCREENSHOTS,"atlas-1920.png"),fullPage:true});
  }
}finally{
  await browser?.close();
  await server?.close();
  rmSync(repo,{recursive:true,force:true});
}
