import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {mkdtempSync,writeFileSync,rmSync,realpathSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {indexWorkspace} from "@codeflow/core";
import {startServer} from "@codeflow/server";
const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-layout-")));
let server,browser;
try{
  writeFileSync(join(root,"a.ts"),"export function a(){}");
  server=await startServer(indexWorkspace(root),{workspaceName:"layout-benchmark"});
  const worker=readdirSync(new URL("./dist/assets/",import.meta.url)).filter(n=>/^layout\.worker-.*\.js$/.test(n));
  assert.equal(worker.length,1);
  browser=await chromium.launch({channel:process.env.ATLAS_BROWSER_CHANNEL||"msedge",headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:720}});
  await page.goto(server.launchUrl);
  const nodes=Array.from({length:200},(_,i)=>"n"+i),edges=[];
  for(let i=0;i<199;i++)edges.push({id:"e"+edges.length,source:nodes[i],target:nodes[i+1]});
  for(let distance=2;edges.length<500;distance++)for(let i=0;i<200-distance&&edges.length<500;i++)
    edges.push({id:"e"+edges.length,source:nodes[i],target:nodes[i+distance]});
  const cases=[{direction:"RIGHT",nodes,edges},{direction:"DOWN",nodes:nodes.slice(0,40),edges:edges.filter(e=>Number(e.source.slice(1))<40&&Number(e.target.slice(1))<40)}];
  for(const request of cases){
    const times=[];
    for(let i=0;i<5;i++){
      const result=await page.evaluate(async ({url,request})=>new Promise(resolve=>{
        const start=performance.now(),worker=new Worker(url,{type:"module"});
        let timer;
        const finish=data=>{clearTimeout(timer);worker.terminate();resolve({...data,ms:performance.now()-start});};
        timer=setTimeout(()=>finish({error:"Benchmark timeout"}),15000);
        worker.onerror=()=>finish({error:"Worker error"});
        worker.onmessage=e=>finish(e.data);
        worker.postMessage(request);
      }),{url:server.origin+"/assets/"+worker[0],request});
      assert.ok(!result.error,result.error);
      assert.equal(Object.keys(result.positions).length,request.nodes.length);
      assert.ok(Object.values(result.positions).every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)));
      const a=result.positions.n0,b=result.positions.n1;
      assert.ok(request.direction==="DOWN"?b.y>a.y:b.x>a.x);
      times.push(Math.round(result.ms*100)/100);
    }
    const sorted=[...times].sort((a,b)=>a-b);
    console.log(JSON.stringify({direction:request.direction,nodes:request.nodes.length,edges:request.edges.length,timesMs:times,medianMs:sorted[2],p95Ms:sorted[4],within2s:sorted[4]<=2000,scope:"built browser worker + IPC; excludes React rendering"}));
  }
  const invalid=await page.evaluate(async url=>new Promise(resolve=>{
    const worker=new Worker(url,{type:"module"});const timer=setTimeout(()=>{worker.terminate();resolve(null);},5000);
    worker.onmessage=e=>{clearTimeout(timer);worker.terminate();resolve(e.data);};
    worker.postMessage({direction:"RIGHT",nodes:Array.from({length:201},(_,i)=>"n"+i),edges:[]});
  }),server.origin+"/assets/"+worker[0]);
  assert.ok(invalid?.error,"Oversized layout must fail");
}finally{await browser?.close();await server?.close();rmSync(root,{recursive:true,force:true});}
