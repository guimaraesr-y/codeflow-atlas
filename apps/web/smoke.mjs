import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {mkdtempSync,writeFileSync,rmSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {tmpdir} from "node:os";
import {indexWorkspace,readIndexedSource} from "@codeflow/core";
import {startServer} from "@codeflow/server";
import {reindexWorkspace} from "../cli/dist/reindex.js";

const repo=realpathSync(mkdtempSync(join(tmpdir(),"atlas-ui-smoke-")));
let server,browser;
try{
  writeFileSync(join(repo,"api.ts"),"import express from 'express'; const app=express(); function save(){return 1;} function createOrder(){save();} app.post('/orders',createOrder);");
  const graph=indexWorkspace(repo);
  assert.equal(graph.snapshot.status,"complete",JSON.stringify(graph.diagnostics));
  let release;
  const reindex=async()=>{await new Promise(resolve=>{release=resolve;});return reindexWorkspace(repo);};
  server=await startServer(graph,{workspaceName:"Orders demo",readSource:s=>readIndexedSource(repo,s),reindex});
  browser=await chromium.launch({channel:process.env.ATLAS_BROWSER_CHANNEL||"msedge",headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:720}});
  const errors=[],external=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(!r.url().startsWith(server.origin+"/")&&!r.url().startsWith("data:"))external.push(r.url());});
  await page.goto(server.launchUrl);
  await page.getByRole("heading",{name:"POST /orders",exact:true}).first().waitFor();
  await page.locator(".react-flow__node").first().waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
  await page.getByRole("button",{name:"View code",exact:true}).click();
  await page.getByLabel("Source code").waitFor();
  assert.match(await page.getByLabel("Source code").innerText(),/app.post/);
  await page.locator("button.relation").filter({hasText:"handles"}).click();
  await page.getByRole("button",{name:"View evidence 1",exact:true}).click();
  await page.getByLabel("Source code").waitFor();
  assert.match(await page.locator(".inspector").innerText(),/A-07/);
  assert.ok(!new URL(page.url()).hash,"bootstrap fragment removed");
  assert.equal(await page.locator(".react-flow__node").count(),3);
  await page.getByLabel("Search symbols").fill("createOrder");
  await page.getByRole("button",{name:"Go",exact:true}).click();
  await page.locator(".result").filter({hasText:"createOrder"}).click();
  await page.locator(".graph-footer").getByText("2 nodes · 1 edges",{exact:true}).waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
  await page.getByRole("button",{name:"Toggle color theme"}).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"),"light");
  await page.setViewportSize({width:1920,height:1080});
  await page.reload();
  await page.locator(".react-flow__node").first().waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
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
  if(process.env.ATLAS_SMOKE_SCREENSHOTS){
    await page.setViewportSize({width:1280,height:720});
    await page.screenshot({path:join(process.env.ATLAS_SMOKE_SCREENSHOTS,"atlas-1280.png"),fullPage:true});
    await page.setViewportSize({width:1920,height:1080});
    await verifyFit();
    await page.screenshot({path:join(process.env.ATLAS_SMOKE_SCREENSHOTS,"atlas-1920.png"),fullPage:true});
  }
  writeFileSync(join(repo,"api.ts"),"// modified after snapshot");
  await page.getByRole("button",{name:"View code",exact:true}).click();
  await page.getByRole("alert").filter({hasText:"Source changed"}).waitFor();
  assert.equal(await page.getByLabel("Source code").count(),0);
  const oldSnapshot=await page.locator(".workspace-title small").innerText();
  writeFileSync(join(repo,"api.ts"),"export function refreshed(){return 42;}");
  await page.getByRole("button",{name:"Reindex",exact:true}).click();
  await page.getByText("Indexing workspace",{exact:true}).waitFor();
  assert.equal(await page.locator(".workspace-title small").innerText(),oldSnapshot);
  await page.getByRole("button",{name:"Cancel indexing",exact:true}).click();
  await page.getByText("Cancelling indexing",{exact:true}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Reindex",exact:true}).isDisabled(),true);
  release();
  await page.getByText("Indexing cancelled",{exact:true}).waitFor({timeout:20000});
  assert.equal(await page.locator(".workspace-title small").innerText(),oldSnapshot);
  await page.getByRole("button",{name:"Reindex",exact:true}).click();
  await page.getByText("Indexing workspace",{exact:true}).waitFor();
  await page.reload();
  await page.getByText("Indexing workspace",{exact:true}).waitFor();
  release();
  await page.getByText("Current snapshot is up to date.",{exact:true}).waitFor({timeout:20000});
  assert.notEqual(await page.locator(".workspace-title small").innerText(),oldSnapshot);
  await page.getByText("1 indexed files",{exact:true}).waitFor();
  await page.locator(".file-toggle").filter({hasText:"api.ts"}).click();
  await page.locator(".file-symbol").filter({hasText:"refreshed"}).click();
  await page.locator(".toolbar h1").getByText("refreshed",{exact:true}).waitFor();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(JSON.stringify({reindexUI:true,reindexCancel:true,reindexReload:true,staleSourceRejected:true,browser:"installed Chromium",routeNodes:3,searchNodes:2,sessionReload:true,lightMode:true,elkLayout:true,sourceEvidence:true,mobileNoHorizontalOverflow:true,errors,externalRequests:external.length}));
}finally{
  await browser?.close();
  await server?.close();
  rmSync(repo,{recursive:true,force:true});
}

// Regression against the actual mixed-language fixture: it has no framework entries.
const mixed=realpathSync(fileURLToPath(new URL("../../fixtures/mixed/",import.meta.url)));
const mixedGraph=indexWorkspace(mixed);
assert.equal(mixedGraph.sources.length,3);
assert.equal(mixedGraph.symbols.filter(s=>s.kind==="entry").length,0);
let mixedServer,mixedBrowser;
try{
  mixedServer=await startServer(mixedGraph,{workspaceName:"mixed",readSource:s=>readIndexedSource(mixed,s)});
  mixedBrowser=await chromium.launch({channel:process.env.ATLAS_BROWSER_CHANNEL||"msedge",headless:true});
  const page=await mixedBrowser.newPage({viewport:{width:1280,height:720}});
  const errors=[],external=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",req=>{if(!req.url().startsWith(mixedServer.origin+"/")&&!req.url().startsWith("data:"))external.push(req.url());});
  await page.goto(mixedServer.launchUrl);
  await page.getByText("3 indexed files",{exact:true}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Files",exact:true}).getAttribute("class"),"active");
  const expected=["python/worker.py","src/orders.ts","src/repository.ts"];
  assert.equal(await page.locator(".file-toggle").count(),3);
  await page.getByRole("button",{name:"File graph",exact:true}).click();
  await page.getByText("Linked files · 2 nodes · 1 edges",{exact:true}).waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
  assert.equal(await page.locator(".react-flow__node").count(),2);
  await page.locator("button.relation").filter({hasText:"imports"}).click();
  await page.getByText("1 indexed cross-file occurrences",{exact:true}).waitFor();
  await page.getByRole("button",{name:"View evidence 1",exact:true}).click();
  await page.getByLabel("Source code").waitFor();
  assert.match(await page.getByLabel("Source code").innerText(),/import/);
  await page.getByLabel("Mode",{exact:true}).selectOption("calls");
  await page.getByText("Linked files · 2 nodes · 1 edges",{exact:true}).waitFor();
  await page.locator("button.relation").filter({hasText:"calls"}).waitFor();
  await page.getByLabel("Mode",{exact:true}).selectOption("integrations");
  await page.getByRole("heading",{name:"No linked files in this mode",exact:true}).waitFor();
  await page.getByRole("button",{name:"Back to flow",exact:true}).click();
  await page.getByRole("heading",{name:"Explore your code",exact:true}).waitFor();
  for(const path of expected)await page.locator(".file-toggle").filter({hasText:path}).waitFor();
  await page.locator(".file-toggle").filter({hasText:"src/orders.ts"}).click();
  await page.locator(".file-symbol").filter({hasText:"createOrder"}).click();
  await page.locator(".graph-footer").getByText("3 nodes · 2 edges",{exact:true}).waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
  await page.getByRole("button",{name:"View control flow (CFG)",exact:true}).click();
  await page.locator(".toolbar h1").getByText("CFG · createOrder",{exact:true}).waitFor();
  await page.locator(".react-flow__node.cfg-branch").waitFor();
  await page.locator(".react-flow__node.cfg-return").waitFor();
  await page.locator(".react-flow__node.cfg-throw").waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
  await page.getByRole("button",{name:"Back to flow",exact:true}).click();
  await page.locator(".toolbar h1").getByText("createOrder",{exact:true}).waitFor();
  await page.locator(".file-toggle").filter({hasText:"python/worker.py"}).click();
  await page.locator(".file-symbol").filter({hasText:"send_receipt"}).click();
  await page.locator(".toolbar h1").getByText("send_receipt",{exact:true}).waitFor();
  await page.getByRole("button",{name:"View control flow (CFG)",exact:true}).click();
  await page.locator(".toolbar h1").getByText("CFG · send_receipt",{exact:true}).waitFor();
  await page.locator(".react-flow__node.cfg-return").waitFor();
  await page.getByRole("button",{name:"Back to flow",exact:true}).click();
  await page.locator(".toolbar h1").getByText("send_receipt",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Set path start",exact:true}).click();
  await page.locator(".file-symbol").filter({hasText:"format_receipt"}).click();
  await page.locator(".toolbar h1").getByText("format_receipt",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Find path to this symbol",exact:true}).click();
  await page.getByText("Path found · 2 nodes · 1 edges",{exact:true}).waitFor();
  await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
  await page.getByRole("button",{name:"Back to flow",exact:true}).click();
  await page.locator(".toolbar h1").getByText("format_receipt",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Set path start",exact:true}).click();
  await page.locator(".file-symbol").filter({hasText:"send_receipt"}).click();
  await page.locator(".toolbar h1").getByText("send_receipt",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Find path to this symbol",exact:true}).click();
  await page.getByRole("heading",{name:"No path within depth",exact:true}).waitFor();
  await page.getByRole("button",{name:"Clear path",exact:true}).click();
  await page.locator(".toolbar h1").getByText("send_receipt",{exact:true}).waitFor();
  await page.getByRole("button",{name:"View file source",exact:true}).click();
  await page.getByLabel("Source code").waitFor();
  assert.match(await page.getByLabel("Source code").innerText(),/send_receipt/);
  await page.getByRole("button",{name:"Entries",exact:true}).click();
  await page.getByText("No framework entries found. Browse Files or search for a symbol.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Files",exact:true}).click();
  await page.getByText("3 indexed files",{exact:true}).waitFor();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(JSON.stringify({mixedFixture:true,fileGraph:true,fileGraphEvidence:true,fileGraphEmpty:true,pathFound:true,pathNotFound:true,cfgTypescript:true,cfgPython:true,files:expected,entryCount:0,fileSymbols:true,typescriptFlow:true,pythonFlow:true,fileSource:true,errors,externalRequests:external.length}));
  if(process.env.ATLAS_SMOKE_SCREENSHOTS){
    await page.locator(".file-toggle").filter({hasText:"src/orders.ts"}).click();
    await page.locator(".file-symbol").filter({hasText:"createOrder"}).click();
    await page.locator(".toolbar h1").getByText("createOrder",{exact:true}).waitFor();
    await page.getByText("ELK layout",{exact:false}).waitFor({timeout:15000});
    await page.screenshot({path:join(process.env.ATLAS_SMOKE_SCREENSHOTS,"atlas-mixed-files.png"),fullPage:true});
  }
}finally{
  await mixedBrowser?.close();
  await mixedServer?.close();
}
