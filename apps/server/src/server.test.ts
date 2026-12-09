import {test} from "node:test";
import assert from "node:assert/strict";
import {request} from "node:http";
import type {Graph} from "@codeflow/contracts";
import {startServer} from "./index.js";
const hash="a".repeat(64),span={start:{line:1,column:1},end:{line:1,column:5}};
function graph():Graph{
  return {snapshot:{id:"snap1",schemaVersion:1,analyzerVersion:"test",configHash:hash,manifestHash:hash,dirty:true,createdAt:"2026-12-08T00:00:00Z",status:"complete",coverage:{eligible:1,parsed:1,partial:0,failed:0,skipped:0}},
    sources:[{fileId:"f1",relativePath:"src/a.ts",language:"typescript",contentHash:hash,encoding:"utf-8",size:10,parseStatus:"parsed"}],
    symbols:[{id:"a",fileId:"f1",name:"run",qualifiedName:"run",kind:"function",parentId:null,span,attributes:{}}],
    boundaries:[],controls:[],edges:[],diagnostics:[]};
}
test("real loopback API: one-time bootstrap, host/origin/CSRF guards and bounded queries",async t=>{
  let stale=false;
  const server=await startServer(graph(),{workspaceName:"fixture",readSource:()=>{if(stale)throw new Error("stale");return "test";}});
  t.after(()=>server.close());
  assert.match(server.origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const url=(path:string)=>server.origin+path,token=new URL(server.launchUrl).hash.slice("#bootstrap=".length);
  const post=(path:string,body:unknown,headers:Record<string,string>={})=>fetch(url(path),{method:"POST",headers:{"Content-Type":"application/json","Origin":server.origin,"X-Atlas-CSRF":"1",...headers},body:JSON.stringify(body)});
  const root=await fetch(url("/"));assert.equal(root.status,200);const html=await root.text();
  const script=/src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  assert.ok(script,"production UI bundle is served");
  const asset=await fetch(url(script));assert.equal(asset.status,200);assert.match(asset.headers.get("content-type")!,/javascript/);
  assert.equal((await fetch(url("/assets/missing.js"))).status,401);
  assert.equal((await fetch(url("/v1/workspaces/current"))).status,401);
  assert.equal((await fetch(url("/v1/files?snapshotId=snap1"))).status,401);
  assert.equal((await post("/v1/session",{token},{Origin:"http://evil.test"})).status,403);
  assert.equal((await post("/v1/session",{token},{"X-Atlas-CSRF":"0"})).status,403);
  const session=await post("/v1/session",{token});assert.equal(session.status,200);
  const set=session.headers.get("set-cookie")!;assert.match(set,/HttpOnly; SameSite=Strict/);
  const Cookie=set.split(";")[0]!;
  assert.equal((await post("/v1/session",{token})).status,401);
  assert.equal((await fetch(url("/v1/workspaces/current"),{headers:{Cookie,Origin:"http://evil.test"}})).status,403);
  const rawStatus=(headers:Record<string,string>)=>new Promise<number>((resolve,reject)=>{
    const req=request(url("/v1/workspaces/current"),{headers},res=>{res.resume();resolve(res.statusCode!);});req.on("error",reject);req.end();
  });
  assert.equal(await rawStatus({Cookie,Host:"evil.test"}),403);
  assert.equal(await rawStatus({Cookie,"Sec-Fetch-Site":"cross-site"}),403);
  const current=await fetch(url("/v1/workspaces/current"),{headers:{Cookie}});
  assert.equal(current.status,200);assert.equal(current.headers.get("cache-control"),"no-store");assert.match(current.headers.get("content-security-policy")!,/frame-ancestors 'none'/);
  assert.equal((await current.json() as {snapshot:{id:string}}).snapshot.id,"snap1");
  const files=await fetch(url("/v1/files?snapshotId=snap1&limit=1"),{headers:{Cookie}});
  assert.equal(files.status,200);
  const listed=await files.json() as {total:number;items:{source:{relativePath:string};symbolCount:number}[];nextOffset:number|null};
  assert.equal(listed.total,1);assert.equal(listed.items[0]?.source.relativePath,"src/a.ts");assert.equal(listed.items[0]?.symbolCount,1);assert.equal(listed.nextOffset,null);
  const syms=await fetch(url("/v1/files/f1/symbols?snapshotId=snap1"),{headers:{Cookie}});
  assert.equal(syms.status,200);assert.equal((await syms.json() as {items:{id:string}[]}).items[0]?.id,"a");
  for(const [path,status] of [["/v1/files?snapshotId=stale",409],["/v1/files?snapshotId=snap1&limit=201",400],["/v1/files/unknown/symbols?snapshotId=snap1",404],["/v1/files?snapshotId=snap1&path=../private",400]] as const)
    assert.equal((await fetch(url(path),{headers:{Cookie}})).status,status);
  const search=await fetch(url("/v1/search?q=run&snapshotId=snap1"),{headers:{Cookie}});
  assert.equal(search.status,200);assert.equal((await search.json() as {total:number}).total,1);
  assert.equal((await fetch(url("/v1/search?q=run&snapshotId=stale"),{headers:{Cookie}})).status,409);
  assert.equal((await fetch(url("/v1/search?q=run&snapshotId=snap1&extra=1"),{headers:{Cookie}})).status,400);
  const flow=await post("/v1/graph/query",{operation:"neighbors",snapshotId:"snap1",roots:["a"],depth:2},{Cookie});
  assert.equal(flow.status,200);assert.equal((await flow.json() as {nodes:unknown[]}).nodes.length,1);
  assert.equal((await post("/v1/graph/query",{operation:"neighbors",snapshotId:"snap1",roots:["a"],depth:101},{Cookie})).status,400);
  assert.equal((await post("/v1/graph/query",{operation:"neighbors",snapshotId:"snap1",roots:["a"],depth:2,workspace:"C:/private"},{Cookie})).status,400);
  assert.equal((await post("/v1/graph/query",{operation:"neighbors",snapshotId:"snap1",roots:["a".repeat(40000)]},{Cookie})).status,413);
  assert.equal((await fetch(url("/v1/source/f1?snapshotId=snap1"),{headers:{Cookie}})).status,200);
  stale=true;assert.equal((await fetch(url("/v1/source/f1?snapshotId=snap1"),{headers:{Cookie}})).status,409);
  assert.equal((await fetch(url("/v1/source/unknown?snapshotId=snap1"),{headers:{Cookie}})).status,404);
});
