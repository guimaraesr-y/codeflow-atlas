import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve,join } from "node:path";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
const main=fileURLToPath(new URL("./main.js",import.meta.url));
function cli(...args:string[]) { return spawnSync(process.execPath,[main,...args],{encoding:"utf8",timeout:10000}); }
test("help describes experimental features and optional cache",()=>{
  const r=cli("--help"); assert.equal(r.status,0); assert.match(r.stdout,/experimental/); assert.match(r.stdout,/--cache/);
});
test("version and invalid argument",()=>{
  assert.equal(cli("--version").stdout.trim(),"0.1.0");
  assert.equal(cli("index").status,2);
  assert.equal(cli("doctor","--unknown").status,2);
});
test("doctor JSON is machine readable",()=>{
  const r=cli("doctor","--json"); assert.ok(r.status===0 || r.status===4);
  const result=JSON.parse(r.stdout); assert.equal(result.schemaVersion,1); assert.equal(result.stage,"static-index-preview");
  assert.equal(result.status,r.status===0?"ok":"partial");
});

test("index mixed fixture yields validated JSON across languages",()=>{
  const r=cli("index",resolve(import.meta.dirname,"../../../fixtures/mixed"),"--json");
  assert.equal(r.status,0,r.stderr); const g=JSON.parse(r.stdout);
  assert.equal(g.snapshot.coverage.parsed,3);
  assert.ok(g.edges.some((e:{kind:string;resolution:string})=>e.kind==="calls"&&e.resolution==="resolved"));
});

test("search, flow, path and cfg work through CLI with same snapshot",()=>{
  const workspace=resolve(import.meta.dirname,"../../../fixtures/mixed");
  const find=(name:string)=>{
    const r=cli("search",name,"--workspace",workspace);
    assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  };
  const a=find("createOrder"),b=find("save");
  const from=a.items.find((x:{symbol:{name:string}})=>x.symbol.name==="createOrder").symbol.id;
  const to=b.items.find((x:{symbol:{name:string}})=>x.symbol.name==="save").symbol.id;
  const flow=cli("flow",from,"--workspace",workspace,"--depth","2");
  assert.equal(flow.status,0,flow.stderr);const f=JSON.parse(flow.stdout);
  assert.equal(f.snapshotId,a.snapshotId);assert.ok(f.nodes.some((n:{id:string})=>n.id===to));
  const path=cli("path",from,to,"--workspace",workspace);
  assert.equal(path.status,0,path.stderr);assert.equal(JSON.parse(path.stdout).status,"found");
  const cfg=cli("cfg",from,"--workspace",workspace);
  assert.equal(cfg.status,0,cfg.stderr);assert.ok(JSON.parse(cfg.stdout).nodes.length>0);
  assert.equal(cli("flow",from,"--workspace",workspace,"--depth","-1").status,2);
  assert.equal(cli("search","x").status,2);
});

test("cache CLI: fresh and explicitly historical queries, full rebuild, invalid options",t=>{
  const base=mkdtempSync(join(tmpdir(),"atlas-cli-cache-")),workspace=join(base,"repo"),cache=join(base,"cache");
  mkdirSync(workspace);mkdirSync(cache);t.after(()=>rmSync(base,{recursive:true,force:true}));
  const file=join(workspace,"a.ts");
  writeFileSync(file,"export function before(){}");
  const first=cli("index",workspace,"--cache",cache);assert.equal(first.status,0,first.stderr);
  const id=JSON.parse(first.stdout).snapshotId;
  writeFileSync(file,"export function after(){}");
  const old=cli("search","before","--workspace",workspace,"--cache",cache,"--cached","--snapshot",id);
  assert.equal(old.status,0,old.stderr);
  assert.equal(JSON.parse(old.stdout).sourceFreshness,"not_checked_cached_snapshot");
  assert.equal(JSON.parse(old.stdout).total,1);
  const fresh=cli("search","after","--workspace",workspace,"--cache",cache);
  assert.equal(fresh.status,0,fresh.stderr);
  assert.equal(JSON.parse(fresh.stdout).total,1);
  assert.notEqual(JSON.parse(fresh.stdout).snapshotId,id);
  assert.equal(cli("search","before","--workspace",workspace,"--cached").status,2);
  assert.equal(cli("search","before","--workspace",workspace,"--cache",cache,"--cached","--snapshot","missing").status,2);
  const full=cli("index",workspace,"--cache",cache,"--full");
  assert.equal(full.status,0,full.stderr);assert.match(full.stderr,/"analyzed":\["ts"\]/);
  assert.equal(cli("index",workspace,"--cache",workspace).status,3);
});

test("framework entry is searchable and navigable through handler and service without executing project",t=>{
  const base=mkdtempSync(join(tmpdir(),"atlas-framework-cli-")),workspace=join(base,"repo");
  mkdirSync(workspace);t.after(()=>rmSync(base,{recursive:true,force:true}));
  writeFileSync(join(workspace,"service.ts"),"export function persist(){}");
  writeFileSync(join(workspace,"controller.ts"),"import {persist} from './service.js'; export function createOrder(){persist();}");
  writeFileSync(join(workspace,"app.ts"),"import express from 'express'; import {createOrder} from './controller.js'; const app=express(); app.post('/orders',createOrder);");
  const catalog=cli("entries","--workspace",workspace,"--framework","express","--method","POST");
  assert.equal(catalog.status,0,catalog.stderr);
  const entries=JSON.parse(catalog.stdout);assert.equal(entries.total,1);assert.equal(entries.items[0].handlerCount,1);
  const result=cli("search","POST /orders","--workspace",workspace);
  assert.equal(result.status,0,result.stderr);
  const matches=JSON.parse(result.stdout);
  const root=matches.items.find((x:{symbol:{kind:string;name:string}})=>x.symbol.kind==="entry"&&x.symbol.name==="POST /orders")?.symbol.id;
  assert.ok(root);assert.equal(root,entries.items[0].symbol.id);
  const integration=cli("flow",root,"--workspace",workspace,"--mode","integrations");
  assert.equal(integration.status,0,integration.stderr);assert.equal(JSON.parse(integration.stdout).edges.length,1);
  const flow=cli("flow",root,"--workspace",workspace,"--depth","2","--snapshot",matches.snapshotId);
  assert.equal(flow.status,0,flow.stderr);
  const g=JSON.parse(flow.stdout);
  assert.ok(g.nodes.some((n:{node:{name:string};distance:number})=>n.node.name==="createOrder"&&n.distance===1));
  assert.ok(g.nodes.some((n:{node:{name:string};distance:number})=>n.node.name==="persist"&&n.distance===2));
  assert.ok(g.edges.some((e:{kind:string;resolution:string})=>e.kind==="handles"&&e.resolution==="inferred"));
});

test("reindex worker reads current workspace in an isolated process",async t=>{
  const {realpathSync}=await import("node:fs"),{reindexWorkspace}=await import("./reindex.js");
  const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-reindex-")));t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"a.ts"),"export function before(){}");
  const phases:string[]=[];
  const a=await reindexWorkspace(root,event=>phases.push(event.phase));assert.equal(a.snapshot.status,"complete");
  assert.deepEqual(phases,["discovery","typescript","python","integrations","validation"]);
  writeFileSync(join(root,"a.ts"),"export function after(){}");
  const b=await reindexWorkspace(root);assert.notEqual(a.snapshot.id,b.snapshot.id);
  assert.ok(b.symbols.some(s=>s.name==="after"));assert.ok(!b.symbols.some(s=>s.name==="before"));
});

test("cached reindex stages partitions without publication and commits only on explicit acceptance",async t=>{
  const {realpathSync}=await import("node:fs"),{prepareReindexWorkspace}=await import("./reindex.js");
  const {GraphStore}=await import("@codeflow/graph-store"),{indexWithCache,indexWorkspace}=await import("@codeflow/core");
  const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-stage-"))),cache=realpathSync(mkdtempSync(join(tmpdir(),"atlas-stage-cache-")));
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(cache,{recursive:true,force:true});});
  writeFileSync(join(root,"a.ts"),"export function before(){}");writeFileSync(join(root,"b.py"),"def b(): pass");
  const store=new GraphStore(root,cache);
  try{
    const before=indexWithCache(root,store).graph;
    writeFileSync(join(root,"a.ts"),"export function after(){}");
    const staged=await prepareReindexWorkspace(root,cache);
    assert.equal(staged.graph.snapshot.id,indexWorkspace(root).snapshot.id);
    assert.equal(staged.parts?.length,2);assert.deepEqual(store.latest(),before);
    const retained=staged.parts!.find(p=>p.language==="python")!;
    assert.ok("retainedDigest" in retained&&!("facts" in retained));
    assert.ok("facts" in staged.parts!.find(p=>p.language==="ts")!);
    store.publish(staged.graph,staged.parts,staged.fingerprint);
    assert.deepEqual(indexWithCache(root,store).stats.reused,["ts","python"]);
    assert.equal(store.latest()?.snapshot.id,staged.graph.snapshot.id);
    writeFileSync(join(root,"a.ts"),"export function broken(");
    const partial=await prepareReindexWorkspace(root,cache);
    assert.equal(partial.graph.snapshot.status,"partial");assert.deepEqual(partial.parts,[]);
    assert.equal(store.latest()?.snapshot.id,staged.graph.snapshot.id);
  }finally{store.close();}
});

test("real reindex process cancellation rejects promptly during analysis and permits next job",async t=>{
  const {realpathSync}=await import("node:fs"),{reindexWorkspace}=await import("./reindex.js");
  const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-cancel-")));t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(let i=0;i<600;i++)writeFileSync(join(root,"a"+i+".ts"),"export function f"+i+"(){return "+i+";}");
  const abort=new AbortController();let started=0;
  await assert.rejects(reindexWorkspace(root,event=>{
    if(event.phase==="typescript"){started=performance.now();setTimeout(()=>abort.abort(),100);}
  },abort.signal),/cancelled/);
  assert.ok(started>0);assert.ok(performance.now()-started<3000,"Cancellation exceeded 3s");
  await assert.rejects(reindexWorkspace(root,undefined,abort.signal),/cancelled/);
  const next=await reindexWorkspace(root);assert.equal(next.snapshot.status,"complete");assert.equal(next.sources.length,600);
});

test("prepared exact cache hit avoids partition transfer and refuses superseded marker",async t=>{
  const {realpathSync}=await import("node:fs"),{prepareReindexWorkspace}=await import("./reindex.js");
  const {GraphStore}=await import("@codeflow/graph-store"),{indexWithCache}=await import("@codeflow/core");
  const {persistentViews}=await import("./view-store.js");
  const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-exact-"))),cache=realpathSync(mkdtempSync(join(tmpdir(),"atlas-exact-cache-")));
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(cache,{recursive:true,force:true});});
  const file=join(root,"a.ts");writeFileSync(file,"export function a(){}");
  const store=new GraphStore(root,cache);
  try{
    const first=indexWithCache(root,store).graph;
    const staged=await prepareReindexWorkspace(root,cache);
    assert.equal(staged.parts,undefined);assert.match(staged.fingerprint??"",/^[0-9a-f]{64}$/);
    assert.deepEqual(staged.graph,first);
    const persistence=persistentViews(root,cache);
    assert.deepEqual(persistence.publish(staged.graph,staged.parts,staged.fingerprint),first);
    writeFileSync(file,"export function b(){}");
    const changed=await prepareReindexWorkspace(root,cache);
    assert.equal(changed.parts?.length,1);
    persistence.publish(changed.graph,changed.parts,changed.fingerprint);
    assert.throws(()=>persistence.publish(staged.graph,staged.parts,staged.fingerprint),/Prepared cache changed/);
    assert.equal(store.latest()?.snapshot.id,changed.graph.snapshot.id);
    const hit=await prepareReindexWorkspace(root,cache);assert.equal(hit.parts,undefined);assert.deepEqual(hit.graph,store.latest());
  }finally{store.close();}
});

test("prepared reindex can reuse isolated Python files without losing graph facts",async t=>{
  const {realpathSync}=await import("node:fs"),{prepareReindexWorkspace}=await import("./reindex.js");
  const {GraphStore}=await import("@codeflow/graph-store"),{indexWithCache,indexWorkspace}=await import("@codeflow/core");
  const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-selective-"))),cache=realpathSync(mkdtempSync(join(tmpdir(),"atlas-selective-cache-")));
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(cache,{recursive:true,force:true});});
  writeFileSync(join(root,"a.py"),"def a(): return 1");
  writeFileSync(join(root,"b.py"),"def b(): return 2");
  const store=new GraphStore(root,cache);
  try{
    indexWithCache(root,store);
    writeFileSync(join(root,"a.py"),"def a(): return 3");
    const prepared=await prepareReindexWorkspace(root,cache);
    assert.equal(prepared.graph.snapshot.id,indexWorkspace(root).snapshot.id);
    assert.equal(prepared.graph.sources.length,2);
    assert.ok(prepared.graph.symbols.some(s=>s.name==="b"));
    const accepted=store.publish(prepared.graph,prepared.parts,prepared.fingerprint);
    assert.deepEqual(store.latest(),accepted);
  }finally{store.close();}
});
