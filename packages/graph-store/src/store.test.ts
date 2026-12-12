import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,renameSync,symlinkSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {GraphStore,cacheLocation} from "./index.js";
import {indexWithCache,indexWorkspace,prepareIndexWithCache} from "@codeflow/core";
function setup(t:TestContext){
  const base=mkdtempSync(join(tmpdir(),"atlas-store-")),workspace=join(base,"repo"),cache=join(base,"cache");
  mkdirSync(workspace);mkdirSync(cache);
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  return {base,workspace,cache};
}
function normalized(g:ReturnType<typeof indexWorkspace>){return {...g,snapshot:{...g.snapshot,createdAt:""}};}
test("SQLite persists immutable snapshots and unchanged partitions; full equivalence",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"export function a(){return 1;}");
  writeFileSync(join(workspace,"b.py"),"def b(): return 2");
  let store=new GraphStore(workspace,cache);
  const first=indexWithCache(workspace,store);assert.deepEqual(first.stats.analyzed,["ts","python"]);assert.equal(first.stats.published,true);
  store.close();store=new GraphStore(workspace,cache);
  try{
    assert.deepEqual(store.latest(),first.graph);
    const hit=indexWithCache(workspace,store);assert.deepEqual(hit.stats.reused,["ts","python"]);assert.equal(hit.stats.snapshotReused,true);assert.equal(hit.stats.published,false);
    assert.deepEqual(hit.graph,first.graph);
    assert.deepEqual(store.latest(),first.graph);
    writeFileSync(join(workspace,"a.ts"),"export function changed(){return 3;}");
    const changed=indexWithCache(workspace,store);
    assert.deepEqual(changed.stats.analyzed,["ts"]);assert.deepEqual(changed.stats.reused,["python"]);
    assert.ok(!changed.graph.symbols.some(s=>s.name==="a"));
    assert.ok(changed.graph.symbols.some(s=>s.name==="changed"));
    assert.deepEqual(normalized(changed.graph),normalized(indexWorkspace(workspace)));
    assert.deepEqual(store.latest(first.graph.snapshot.id),first.graph);
    const full=indexWithCache(workspace,store,{full:true});
    assert.deepEqual(full.stats.analyzed,["ts","python"]);assert.deepEqual(full.stats.reused,[]);
    assert.deepEqual(normalized(full.graph),normalized(changed.graph));
  }finally{store.close();}
  assert.deepEqual(readdirSync(workspace).sort(),["a.ts","b.py"]);
});
test("rename, deletion and new targets invalidate whole dependent language",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"import {f} from './b.js'; export function a(){f();}");
  const store=new GraphStore(workspace,cache);
  try{
    const missing=indexWithCache(workspace,store);
    assert.ok(missing.graph.edges.some(e=>e.kind==="calls"&&e.resolution==="unresolved"));
    writeFileSync(join(workspace,"b.ts"),"export function f(){}");
    const found=indexWithCache(workspace,store);
    assert.deepEqual(found.stats.analyzed,["ts"]);
    assert.ok(found.graph.edges.some(e=>e.kind==="calls"&&e.resolution==="resolved"));
    renameSync(join(workspace,"b.ts"),join(workspace,"c.ts"));
    const renamed=indexWithCache(workspace,store);
    assert.ok(!renamed.graph.sources.some(s=>s.relativePath==="b.ts"));
    assert.deepEqual(normalized(renamed.graph),normalized(indexWorkspace(workspace)));
    rmSync(join(workspace,"c.ts"));
    assert.deepEqual(normalized(indexWithCache(workspace,store).graph),normalized(indexWorkspace(workspace)));
  }finally{store.close();}
});
test("partial failure never replaces last complete snapshot",t=>{
  const {workspace,cache}=setup(t);const file=join(workspace,"a.py");
  writeFileSync(file,"def a(): pass");
  const store=new GraphStore(workspace,cache);
  try{
    const first=indexWithCache(workspace,store);
    writeFileSync(file,"def broken(");
    const bad=indexWithCache(workspace,store);
    assert.equal(bad.graph.snapshot.status,"partial");assert.equal(bad.stats.published,false);
    assert.deepEqual(store.latest(),first.graph);
    writeFileSync(file,"def a(): pass");
    const restored=indexWithCache(workspace,store);assert.deepEqual(restored.stats.reused,["python"]);
  }finally{store.close();}
});
test("retention, payload integrity and path containment",t=>{
  const {base,workspace,cache}=setup(t);
  assert.throws(()=>new GraphStore(workspace,workspace),/outside/);
  const link=join(base,"link");symlinkSync(workspace,link,process.platform==="win32"?"junction":"dir");
  assert.throws(()=>new GraphStore(workspace,link));
  const file=join(workspace,"a.ts"),store=new GraphStore(workspace,cache);
  const ids:string[]=[];
  try{
    for(let i=0;i<4;i++){writeFileSync(file,"function f"+i+"(){}");ids.push(indexWithCache(workspace,store).graph.snapshot.id);}
    assert.equal(store.latest(ids[0]),undefined);
    assert.equal(store.latest()?.snapshot.id,ids[3]);
  }finally{store.close();}
  const db=new DatabaseSync(cacheLocation(workspace,cache).path);
  db.prepare("UPDATE snapshots SET body='{}' WHERE id=?").run(ids[3]!);db.close();
  const corrupt=new GraphStore(workspace,cache);try{assert.throws(()=>corrupt.latest(),/integrity/);}finally{corrupt.close();}
});

test("TypeScript project configuration preserves Python facts, new ignore rules match full",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"export function a(){}");
  writeFileSync(join(workspace,"b.py"),"def b(): pass");
  const store=new GraphStore(workspace,cache);
  try{
    indexWithCache(workspace,store);
    writeFileSync(join(workspace,"package.json"),'{"type":"module"}');
    const changed=indexWithCache(workspace,store);
    assert.deepEqual(changed.stats.analyzed,["ts"]);
    assert.deepEqual(changed.stats.reused,["python"]);
    assert.deepEqual(normalized(changed.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,".gitignore"),"a.ts");
    const ignored=indexWithCache(workspace,store);
    assert.ok(!ignored.graph.sources.some(s=>s.relativePath==="a.ts"));
    assert.deepEqual(normalized(ignored.graph),normalized(indexWorkspace(workspace)));
  }finally{store.close();}
});
test("unknown cache schema and unrelated database are refused without replacing them",t=>{
  const {workspace,cache}=setup(t);
  const path=cacheLocation(workspace,cache).path;
  const db=new DatabaseSync(path);
  db.exec("CREATE TABLE unrelated (value TEXT); INSERT INTO unrelated VALUES ('keep')");
  db.close();
  assert.throws(()=>new GraphStore(workspace,cache),/non-Atlas/);
  const verify=new DatabaseSync(path);
  assert.equal(verify.prepare("SELECT value FROM unrelated").get()?.value,"keep");
  verify.exec("PRAGMA user_version=99");verify.close();
  assert.throws(()=>new GraphStore(workspace,cache),/Unsupported cache schema/);
});
test("snapshot collision rolls back and preserves last valid graph",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"export function a(){}");
  const store=new GraphStore(workspace,cache);
  try{
    const {graph}=indexWithCache(workspace,store);
    const collision=structuredClone(graph);collision.snapshot.dirty=!collision.snapshot.dirty;
    assert.throws(()=>store.publish(collision,[]),/collision/);
    assert.deepEqual(store.latest(),graph);
    assert.deepEqual(indexWithCache(workspace,store).stats.reused,["ts"]);
  }finally{store.close();}
});

test("historical reads are read-only and missing cache is not created",t=>{
  const {workspace,cache}=setup(t);
  assert.throws(()=>new GraphStore(workspace,cache,{readOnly:true}));
  assert.deepEqual(readdirSync(cache),[]);
  writeFileSync(join(workspace,"a.ts"),"export function a(){}");
  const writer=new GraphStore(workspace,cache);
  const {graph}=indexWithCache(workspace,writer);writer.close();
  const reader=new GraphStore(workspace,cache,{readOnly:true});
  try{
    assert.deepEqual(reader.latest(),graph);
    assert.throws(()=>reader.publish(graph,[]));
  }finally{reader.close();}
});

test("v1 cache migrates without losing snapshots; views survive snapshot retention",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"function a(){}");
  let store=new GraphStore(workspace,cache);
  const {graph}=indexWithCache(workspace,store);store.close();
  const db=new DatabaseSync(cacheLocation(workspace,cache).path);
  db.exec("DROP TABLE saved_views; PRAGMA user_version=1;");db.close();
  const reader=new GraphStore(workspace,cache,{readOnly:true});assert.deepEqual(reader.latest(),graph);assert.deepEqual(reader.listViews(),[]);reader.close();
  store=new GraphStore(workspace,cache);
  const view={schemaVersion:1 as const,name:"First",snapshotId:graph.snapshot.id,root:graph.symbols[0]!.id,mode:"calls" as const,direction:"out" as const,depth:2,filter:{},fileGraph:false,fileMode:"dependencies" as const,pathPair:null,pathDepth:20,cfgOwnerId:null,groupMode:"none" as const};
  const saved=store.saveView(view);assert.deepEqual(store.latest(),graph);store.close();
  store=new GraphStore(workspace,cache);try{
    assert.deepEqual(store.listViews(),[saved]);
    for(let i=0;i<4;i++){writeFileSync(join(workspace,"a.ts"),"function f"+i+"(){}");indexWithCache(workspace,store);}
    assert.equal(store.latest(graph.snapshot.id),undefined);assert.deepEqual(store.listViews(),[saved]);
    assert.equal(store.deleteView(saved.id),true);assert.equal(store.deleteView(saved.id),false);assert.deepEqual(store.listViews(),[]);
  }finally{store.close();}
});

test("durable full reindex publishes snapshot without replacing language partition cache",t=>{
  const {workspace,cache}=setup(t);const file=join(workspace,"a.ts");
  writeFileSync(file,"function a(){}");
  const store=new GraphStore(workspace,cache);try{
    const before=indexWithCache(workspace,store).graph;
    const nextFile=join(workspace,"b.py");writeFileSync(nextFile,"def b(): pass");
    const next=indexWorkspace(workspace);assert.notEqual(before.snapshot.id,next.snapshot.id);
    assert.deepEqual(store.publish(next),next);assert.deepEqual(store.latest(),next);
    const reuse=indexWithCache(workspace,store);assert.deepEqual(reuse.stats.reused,["ts"]);assert.deepEqual(reuse.stats.analyzed,["python"]);
    assert.deepEqual(reuse.graph,next);
    const partial=structuredClone(next);partial.snapshot.status="partial";
    assert.throws(()=>store.publish(partial),/complete/);assert.deepEqual(store.latest(),next);
  }finally{store.close();}
});

test("workspace preferences persist independently and reject invalid values",t=>{
  const {workspace,cache}=setup(t);
  let store=new GraphStore(workspace,cache);
  assert.deepEqual(store.readPreferences(),{theme:"dark",defaultDepth:2});
  store.savePreferences({theme:"light",defaultDepth:4});store.close();
  store=new GraphStore(workspace,cache);
  try{
    assert.deepEqual(store.readPreferences(),{theme:"light",defaultDepth:4});
    assert.throws(()=>store.savePreferences({theme:"light",defaultDepth:99}));
    assert.deepEqual(store.readPreferences(),{theme:"light",defaultDepth:4});
  }finally{store.close();}
});

test("oversized persisted view and preferences are rejected rather than materialized as valid records",t=>{
  const {workspace,cache}=setup(t);
  const writer=new GraphStore(workspace,cache);writer.close();
  const db=new DatabaseSync(cacheLocation(workspace,cache).path);
  db.exec("INSERT INTO saved_views VALUES ('oversized',hex(zeroblob(13000)),'invalid','2026-12-09T00:00:00Z')");
  db.exec("INSERT INTO metadata VALUES ('preferences:v1',hex(zeroblob(600)))");db.close();
  const store=new GraphStore(workspace,cache);try{
    assert.throws(()=>store.listViews(),/integrity/);
    assert.throws(()=>store.readPreferences(),/Invalid workspace preferences/);
  }finally{store.close();}
});

test("exact input fingerprint reuses validated snapshot only after fresh discovery, invalidates on publish/config/content change",t=>{
  const {workspace,cache}=setup(t);
  const file=join(workspace,"a.ts");
  writeFileSync(file,"export function a(){return 1;}");
  const store=new GraphStore(workspace,cache);
  try{
    const first=indexWithCache(workspace,store);
    const same=indexWithCache(workspace,store);assert.equal(same.stats.snapshotReused,true);assert.deepEqual(same.graph,first.graph);
    writeFileSync(file,"export function a(){return 2;}");
    const changed=indexWithCache(workspace,store);assert.notEqual(changed.graph.snapshot.id,first.graph.snapshot.id);
    assert.notEqual(changed.stats.snapshotReused,true);assert.deepEqual(normalized(changed.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,".gitignore"),"ignored.ts");
    writeFileSync(join(workspace,"ignored.ts"),"export function excluded(){}");
    const ignored=indexWithCache(workspace,store);
    assert.notEqual(ignored.stats.snapshotReused,true);assert.deepEqual(normalized(ignored.graph),normalized(indexWorkspace(workspace)));
    assert.equal(indexWithCache(workspace,store).stats.snapshotReused,true);
    store.publish(ignored.graph); // non-index publication must clear marker
    assert.notEqual(indexWithCache(workspace,store).stats.snapshotReused,true);
    assert.notEqual(indexWithCache(workspace,store,{full:true}).stats.snapshotReused,true);
    writeFileSync(file,"export function broken(");
    const partial=indexWithCache(workspace,store);assert.equal(partial.graph.snapshot.status,"partial");
    assert.equal(store.latest()?.snapshot.id,ignored.graph.snapshot.id);
  }finally{store.close();}
});

test("cache progress reports discovery, analysis stages, and exact reuse without fake stages",t=>{
  const {workspace,cache}=setup(t);writeFileSync(join(workspace,"a.ts"),"function a(){}");
  const store=new GraphStore(workspace,cache);
  try{
    const phases:string[]=[];
    indexWithCache(workspace,store,{progress:event=>phases.push(event.phase)});
    assert.deepEqual(phases,["discovery","typescript","python","integrations","validation"]);
    phases.length=0;
    assert.equal(indexWithCache(workspace,store,{progress:event=>phases.push(event.phase)}).stats.snapshotReused,true);
    assert.deepEqual(phases,["discovery"]);
    writeFileSync(join(workspace,"a.ts"),"function b(){}");
    phases.length=0;
    indexWithCache(workspace,store,{progress:event=>phases.push(event.phase)});
    assert.deepEqual(phases,["discovery","typescript","python","integrations","validation"]);
  }finally{store.close();}
});

test("prepared incremental publication retains unchanged partition by digest and equals full",t=>{
  const {workspace,cache}=setup(t);
  const ts=join(workspace,"a.ts"),py=join(workspace,"b.py");
  writeFileSync(ts,"export function a(){return 1;}");
  writeFileSync(py,"def b(): return 2");
  const store=new GraphStore(workspace,cache);
  try{
    const first=indexWithCache(workspace,store).graph;
    writeFileSync(ts,"export function a(){return 3;}");
    const prepared=prepareIndexWithCache(workspace,store);
    assert.deepEqual(prepared.stats.reused,["python"]);
    assert.deepEqual(prepared.stats.analyzed,["ts"]);
    const retained=prepared.parts.find(p=>p.language==="python")!;
    assert.ok("retainedDigest" in retained&&/^[0-9a-f]{64}$/.test(retained.retainedDigest));
    assert.ok(!("facts" in retained));
    assert.ok("facts" in prepared.parts.find(p=>p.language==="ts")!);
    assert.deepEqual(store.latest(),first);
    const result=store.publish(prepared.graph,prepared.parts,prepared.fingerprint);
    assert.deepEqual(normalized(result),normalized(indexWorkspace(workspace)));
    assert.deepEqual(store.latest(),result);
    assert.equal(indexWithCache(workspace,store).stats.snapshotReused,true);
  }finally{store.close();}
});
test("retained digest rejects corruption and concurrent replacement without publishing stale snapshots",t=>{
  const {workspace,cache}=setup(t);
  const ts=join(workspace,"a.ts"),py=join(workspace,"b.py");
  writeFileSync(ts,"export function a(){return 1;}");
  writeFileSync(py,"def b(): return 2");
  const store=new GraphStore(workspace,cache);
  try{
    const first=indexWithCache(workspace,store).graph;
    writeFileSync(ts,"export function a(){return 3;}");
    const prepared=prepareIndexWithCache(workspace,store);
    const retained=prepared.parts.find(p=>p.language==="python")!;
    assert.ok("retainedDigest" in retained);
    const bad=prepared.parts.map(p=>p.language==="python"?{language:p.language,key:p.key,retainedDigest:"0".repeat(64)}:p);
    assert.throws(()=>store.publish(prepared.graph,bad,prepared.fingerprint),/Prepared partition changed/);
    assert.deepEqual(store.latest(),first);
    const db=new DatabaseSync(cacheLocation(workspace,cache).path);
    const original=db.prepare("SELECT body FROM partitions WHERE language='python'").get()!.body as string;
    try{
      db.exec("UPDATE partitions SET body='{}' WHERE language='python'");
      assert.throws(()=>store.publish(prepared.graph,prepared.parts,prepared.fingerprint),/integrity/);
      assert.deepEqual(store.latest(),first);
    }finally{db.prepare("UPDATE partitions SET body=? WHERE language='python'").run(original);db.close();}
    writeFileSync(py,"def b(): return 4");
    const other=new GraphStore(workspace,cache);
    let latest;
    try{latest=indexWithCache(workspace,other).graph;}finally{other.close();}
    assert.throws(()=>store.publish(prepared.graph,prepared.parts,prepared.fingerprint),/Prepared partition changed/);
    assert.deepEqual(store.latest(),latest);
    assert.equal(store.latest(prepared.graph.snapshot.id),undefined);
    assert.deepEqual(normalized(latest),normalized(indexWorkspace(workspace)));
  }finally{store.close();}
});

test("configuration-only HTTP link changes reuse Python but recompute cross-language integrations",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"client.ts"),"export function send(){fetch('http://api.test/x');}");
  writeFileSync(join(workspace,"api.py"),"from flask import Flask\napp=Flask(__name__)\n@app.get('/x')\ndef handler(): pass");
  const config=join(workspace,"codeflow.config.json"),store=new GraphStore(workspace,cache);
  try{
    const before=indexWithCache(workspace,store).graph;
    const internal=(g:ReturnType<typeof indexWorkspace>)=>{
      const ids=new Set(g.symbols.map(s=>s.id));return g.edges.filter(e=>e.kind==="http_candidate"&&ids.has(e.toId));
    };
    assert.equal(internal(before).length,0);
    writeFileSync(config,JSON.stringify({services:[{origin:"http://api.test",root:"."}]}));
    const linked=indexWithCache(workspace,store);
    assert.deepEqual(linked.stats.reused,["python"]);
    assert.deepEqual(linked.stats.analyzed,["ts"]);
    assert.equal(internal(linked.graph).length,1);
    assert.notEqual(linked.graph.snapshot.id,before.snapshot.id);
    assert.deepEqual(normalized(linked.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(config,JSON.stringify({services:[{origin:"http://other.test",root:"."}]}));
    const changed=indexWithCache(workspace,store);
    assert.deepEqual(changed.stats.reused,["python"]);
    assert.equal(internal(changed.graph).length,0);
    assert.deepEqual(normalized(changed.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(config,"{bad");
    const partial=indexWithCache(workspace,store);
    assert.equal(partial.graph.snapshot.status,"partial");
    assert.equal(partial.stats.published,false);
    assert.deepEqual(store.latest(),changed.graph);
    writeFileSync(config,JSON.stringify({services:[{origin:"http://other.test",root:"."}]}));
    assert.equal(indexWithCache(workspace,store).stats.snapshotReused,true);
  }finally{store.close();}
});
test("Python partition still invalidates on source-set changes and explicit full rebuild",t=>{
  const {workspace,cache}=setup(t);
  const py=join(workspace,"a.py");
  writeFileSync(py,"def a(): return 1");
  const store=new GraphStore(workspace,cache);
  try{
    indexWithCache(workspace,store);
    writeFileSync(join(workspace,"package.json"),"{}");
    const configOnly=indexWithCache(workspace,store);
    assert.deepEqual(configOnly.stats.reused,["python"]);
    assert.deepEqual(configOnly.stats.analyzed,[]);
    assert.deepEqual(normalized(configOnly.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"b.py"),"from a import a\ndef b(): return a()");
    const added=indexWithCache(workspace,store);
    assert.deepEqual(added.stats.analyzed,["python"]);
    assert.deepEqual(normalized(added.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,".gitignore"),"a.py");
    const ignored=indexWithCache(workspace,store);
    assert.deepEqual(ignored.stats.analyzed,["python"]);
    assert.deepEqual(normalized(ignored.graph),normalized(indexWorkspace(workspace)));
    const full=indexWithCache(workspace,store,{full:true});
    assert.deepEqual(full.stats.analyzed,["python"]);
    assert.deepEqual(normalized(full.graph),normalized(ignored.graph));
  }finally{store.close();}
});

test("Python selective indexing reuses unchanged isolated files and matches full on edit/add/delete",t=>{
  const {workspace,cache}=setup(t);
  for(const [file,source] of [["a.py","def a(): return 1"],["b.py","def b(): return 2"],["c.py","def c(): return 3"],["client.py","from a import a\ndef run(): return a()"]])
    writeFileSync(join(workspace,file!),source!);
  const store=new GraphStore(workspace,cache);
  try{
    indexWithCache(workspace,store);
    writeFileSync(join(workspace,"a.py"),"def a(): return 5");
    const edit=indexWithCache(workspace,store);
    assert.equal(edit.stats.pythonFilesReused,2);
    assert.deepEqual(normalized(edit.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"d.py"),"from b import b\ndef d(): return b()");
    const added=indexWithCache(workspace,store);
    assert.equal(added.stats.pythonFilesReused,1); // b now has a consumer
    assert.deepEqual(normalized(added.graph),normalized(indexWorkspace(workspace)));
    rmSync(join(workspace,"d.py"));
    const deleted=indexWithCache(workspace,store);
    assert.equal(deleted.stats.pythonFilesReused,2);
    assert.deepEqual(normalized(deleted.graph),normalized(indexWorkspace(workspace)));
    const full=indexWithCache(workspace,store,{full:true});
    assert.equal(full.stats.pythonFilesReused,undefined);
    assert.deepEqual(normalized(full.graph),normalized(deleted.graph));
  }finally{store.close();}
});
test("Python selective planner conservatively retains namespace, src alias and nested import dependencies",t=>{
  const {workspace,cache}=setup(t);
  mkdirSync(join(workspace,"src"));mkdirSync(join(workspace,"src","pkg"));
  writeFileSync(join(workspace,"src","pkg","a.py"),"def a(): return 1");
  writeFileSync(join(workspace,"src","pkg","b.py"),"def b(): return 2");
  writeFileSync(join(workspace,"src","pkg","client.py"),"def run():\n    from .a import a\n    return a()");
  writeFileSync(join(workspace,"free.py"),"def f(): return 1");
  writeFileSync(join(workspace,"other.py"),"def g(): return 2");
  const store=new GraphStore(workspace,cache);
  try{
    indexWithCache(workspace,store);
    writeFileSync(join(workspace,"other.py"),"def g(): return 3");
    const edit=indexWithCache(workspace,store);
    assert.equal(edit.stats.pythonFilesReused,4);
    assert.deepEqual(normalized(edit.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"consumer.py"),"def go():\n    import pkg.b\n    return pkg.b.b()");
    const added=indexWithCache(workspace,store);
    assert.equal(added.stats.pythonFilesReused,2);
    assert.deepEqual(normalized(added.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"other.py"),"def bad(");
    const bad=indexWithCache(workspace,store);
    assert.equal(bad.graph.snapshot.status,"partial");
    assert.equal(bad.stats.pythonFilesReused,0);
    assert.deepEqual(store.latest(),added.graph);
  }finally{store.close();}
});

test("Python selective indexing rechecks external provenance when a local namespace appears",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"client.py"),"import requests\ndef go(): return requests.get('http://api.test/x')");
  writeFileSync(join(workspace,"free.py"),"def a(): return 1");
  const store=new GraphStore(workspace,cache);
  try{
    const first=indexWithCache(workspace,store).graph;
    assert.ok(first.edges.some(e=>e.kind==="http_candidate"));
    writeFileSync(join(workspace,"requests.py"),"def get(url): return 1");
    const added=indexWithCache(workspace,store);
    assert.equal(added.stats.pythonFilesReused,1);
    assert.ok(!added.graph.edges.some(e=>e.kind==="http_candidate"));
    assert.deepEqual(normalized(added.graph),normalized(indexWorkspace(workspace)));
    rmSync(join(workspace,"requests.py"));
    const deleted=indexWithCache(workspace,store);
    assert.equal(deleted.stats.pythonFilesReused,1);
    assert.deepEqual(normalized(deleted.graph),normalized(first));
  }finally{store.close();}
});

test("Python connected reuse closes over transitive imports, cycles and changed topology",t=>{
  const {workspace,cache}=setup(t);
  for(const [file,source] of [
    ["a.py","from b import b\ndef a(): return b()"],
    ["b.py","from c import c\ndef b(): return c()"],
    ["c.py","def c(): return 1"],
    ["x.py","from y import y\ndef x(): return y()"],
    ["y.py","from x import x\ndef y(): return 2"],
    ["free.py","def free(): return 3"],
  ])writeFileSync(join(workspace,file!),source!);
  const store=new GraphStore(workspace,cache);
  try{
    indexWithCache(workspace,store);
    writeFileSync(join(workspace,"c.py"),"def c(): return 4");
    const first=indexWithCache(workspace,store);
    assert.equal(first.stats.pythonFilesReused,3);
    assert.deepEqual(normalized(first.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"c.py"),"from x import x\ndef c(): return x()");
    const joined=indexWithCache(workspace,store);
    assert.equal(joined.stats.pythonFilesReused,1);
    assert.deepEqual(normalized(joined.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"c.py"),"def c(): return 5");
    const split=indexWithCache(workspace,store);
    assert.equal(split.stats.pythonFilesReused,3);
    assert.deepEqual(normalized(split.graph),normalized(indexWorkspace(workspace)));
  }finally{store.close();}
});

test("TS selective components preserve connected imports, shared boundaries and topology",t=>{
  const {workspace,cache}=setup(t);
  for(const [file,source] of [
    ["a.ts","import {b} from './b.js'; export function a(){return b()}"],
    ["b.ts","export {c as b} from './c.js'"],
    ["c.ts","export function c(){unknown(); return 1}"],
    ["x.ts","import {y} from './y.js'; export function x(){return y()}"],
    ["y.ts","export function y(){unknown(); return 2}"],
    ["free.ts","export function free(){return 3}"],
  ])writeFileSync(join(workspace,file!),source!);
  const store=new GraphStore(workspace,cache);
  try{
    indexWithCache(workspace,store);
    writeFileSync(join(workspace,"c.ts"),"export function c(){unknown(); return 4}");
    const first=indexWithCache(workspace,store);
    assert.equal(first.stats.tsFilesReused,3);
    assert.deepEqual(normalized(first.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"c.ts"),"import {x} from './x.js'; export function c(){return x()}");
    const joined=indexWithCache(workspace,store);
    assert.equal(joined.stats.tsFilesReused,1);
    assert.deepEqual(normalized(joined.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"c.ts"),"export function c(){return 5}");
    const split=indexWithCache(workspace,store);
    assert.equal(split.stats.tsFilesReused,3);
    assert.deepEqual(normalized(split.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"new.ts"),"export function added(){}");
    const added=indexWithCache(workspace,store);
    assert.equal(added.stats.tsFilesReused,undefined);
    assert.deepEqual(normalized(added.graph),normalized(indexWorkspace(workspace)));
    const full=indexWithCache(workspace,store,{full:true});
    assert.equal(full.stats.tsFilesReused,undefined);
    assert.deepEqual(normalized(full.graph),normalized(added.graph));
  }finally{store.close();}
});
test("TS selective planner falls back for global scope, declarations, dynamic imports and project config",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"export function a(){return 1}");
  writeFileSync(join(workspace,"b.ts"),"export function b(){return 2}");
  const store=new GraphStore(workspace,cache);
  try{
    indexWithCache(workspace,store);
    for(const text of [
      "function b(){return 3}",
      "export {}; declare global { interface Array<T>{ extra(): T } }",
      "export function b(){return import('./a.js')}",
      "export function b(){return require('./a.js')}",
      "import {f} from './missing.js'; export function b(){return f()}",
      "import {f} from 'external'; export function b(){return f()}",
      "/// <reference path='./a.ts' />\nexport function b(){}",
    ]){
      writeFileSync(join(workspace,"b.ts"),text);
      const result=indexWithCache(workspace,store);
      assert.equal(result.stats.tsFilesReused,0);
      assert.deepEqual(normalized(result.graph),normalized(indexWorkspace(workspace)));
      writeFileSync(join(workspace,"b.ts"),"export function b(){return 2}");
      const restored=indexWithCache(workspace,store);
      assert.equal(restored.stats.tsFilesReused,undefined);
      assert.deepEqual(normalized(restored.graph),normalized(indexWorkspace(workspace)));
    }
    writeFileSync(join(workspace,"b.ts"),"export function b(){return 5}");
    writeFileSync(join(workspace,"tsconfig.json"),'{"compilerOptions":{"strict":true}}');
    indexWithCache(workspace,store);
    writeFileSync(join(workspace,"b.ts"),"export function b(){return 6}");
    const configured=indexWithCache(workspace,store);
    assert.equal(configured.stats.tsFilesReused,undefined);
    assert.deepEqual(normalized(configured.graph),normalized(indexWorkspace(workspace)));
  }finally{store.close();}
});

test("TS closed-world receipt is not retroactive after removing a global shadow",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"export function a(){return fetch('https://api.example.test/a')}");
  writeFileSync(join(workspace,"b.ts"),"export {}; declare global { function fetch(url:string): string }");
  writeFileSync(join(workspace,"c.ts"),"export function c(){return 1}");
  const store=new GraphStore(workspace,cache);
  try{
    const prior=indexWithCache(workspace,store);
    assert.ok(!prior.graph.edges.some(e=>e.kind==="http_candidate"));
    writeFileSync(join(workspace,"b.ts"),"export function b(){return 1}");
    const restored=indexWithCache(workspace,store);
    assert.equal(restored.stats.tsFilesReused,undefined);
    assert.ok(restored.graph.edges.some(e=>e.kind==="http_candidate"));
    assert.deepEqual(normalized(restored.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"c.ts"),"export function c(){return 2}");
    const edit=indexWithCache(workspace,store);
    assert.equal(edit.stats.tsFilesReused,2);
    assert.deepEqual(normalized(edit.graph),normalized(indexWorkspace(workspace)));
    writeFileSync(join(workspace,"x.py"),"def x(): return 1");
    const other=indexWithCache(workspace,store);
    assert.deepEqual(other.stats.reused,["ts"]);
    assert.deepEqual(normalized(other.graph),normalized(indexWorkspace(workspace)));
  }finally{store.close();}
});

test("byte-identical republication preserves original snapshot and verifies stored integrity",t=>{
  const {workspace,cache}=setup(t);
  writeFileSync(join(workspace,"a.ts"),"export function a(){return 1}");
  const store=new GraphStore(workspace,cache);
  try{
    const {graph}=indexWithCache(workspace,store);
    assert.deepEqual(store.publish(graph),graph);
    const timestampOnly=structuredClone(graph);timestampOnly.snapshot.createdAt="2026-12-01T00:00:00Z";
    assert.deepEqual(store.publish(timestampOnly),graph);
    const db=new DatabaseSync(cacheLocation(workspace,cache).path);
    try{db.prepare("UPDATE snapshots SET digest=? WHERE id=?").run("0".repeat(64),graph.snapshot.id);}
    finally{db.close();}
    assert.throws(()=>store.publish(graph),/integrity/);
  }finally{store.close();}
});
