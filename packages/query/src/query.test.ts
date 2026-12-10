import {test} from "node:test";
import assert from "node:assert/strict";
import {GraphQuery,QueryError} from "./index.js";
import type {Graph,Edge,SymbolNode} from "@codeflow/contracts";
const hash="a".repeat(64),span={start:{line:1,column:1},end:{line:1,column:5}};
function graph():Graph{
  const files:Graph["sources"]=[{fileId:"f1",relativePath:"src/a.ts",language:"typescript",contentHash:hash,encoding:"utf-8",size:10,parseStatus:"parsed"},
    {fileId:"f2",relativePath:"tests/b.py",language:"python",contentHash:hash,encoding:"utf-8",size:10,parseStatus:"parsed"}];
  const symbol=(id:string,name:string,fileId="f1"):SymbolNode=>({id,fileId,name,qualifiedName:fileId+"."+name,kind:"function",parentId:null,span,attributes:id==="a"?{cfgStatus:"complete"}:{}});
  const evidence={fileId:"f1",sourceHash:hash,span,ruleId:"A-05",adapterVersion:"test",rationale:"fixture"};
  const edge=(id:string,fromId:string,toId:string,kind:Edge["kind"]="calls",resolution:Edge["resolution"]="resolved"):Edge=>({id,fromId,toId,kind,resolution,evidence:[evidence],attributes:{}});
  return {snapshot:{id:"snap1",schemaVersion:1,analyzerVersion:"test",configHash:hash,manifestHash:hash,dirty:true,createdAt:"2026-12-08T00:00:00Z",status:"complete",coverage:{eligible:2,parsed:2,partial:0,failed:0,skipped:0}},
    sources:files,symbols:[symbol("a","run"),symbol("b","save"),symbol("c","format"),symbol("d","save","f2")],
    boundaries:[{id:"ext",kind:"external",label:"external",reason:"fixture"}],
    controls:[{id:"entry",ownerSymbolId:"a",kind:"entry",span:null,label:"Entry"},{id:"exit",ownerSymbolId:"a",kind:"exit",span:null,label:"Exit"}],
    edges:[edge("01","a","b"),edge("02","a","b"),edge("03","b","a"),edge("04","b","c"),edge("05","a","d"),edge("06","c","ext","calls","external"),edge("07","a","c","references"),edge("08","entry","exit","control_next")],
    diagnostics:[{severity:"warning",code:"TEST",message:"fixture",recoverable:true}]};
}
test("search is ranked, homonyms distinct, cursor bound to query/snapshot",()=>{
  const q=new GraphQuery(graph()),a=q.search("save",{limit:1});
  assert.equal(a.total,2);assert.ok(a.cursor);assert.equal(a.items.length,1);
  const b=q.search("save",{limit:1,cursor:a.cursor!});assert.equal(b.items.length,1);
  assert.notEqual(a.items[0]?.symbol.id,b.items[0]?.symbol.id);assert.equal(b.cursor,null);
  assert.throws(()=>q.search("run",{cursor:a.cursor!}),QueryError);
  assert.equal(q.search("save",{language:"python"}).items[0]?.symbol.id,"d");
  assert.throws(()=>q.search(" "),QueryError);
});
test("neighbors preserves cycles, multiple call sites, direction, and depth",()=>{
  const q=new GraphQuery(graph()),a=q.neighbors(["a"],{depth:2});
  assert.deepEqual(a.nodes.map(n=>[n.id,n.distance]),[["a",0],["b",1],["d",1],["c",2]]);
  assert.deepEqual(a.edges.map(e=>e.id),["01","02","05","03","04"]);
  assert.equal(q.neighbors(["a"],{depth:0}).edges.length,0);
  assert.deepEqual(q.neighbors(["a"],{direction:"in",depth:1}).nodes.map(n=>n.id),["a","b"]);
  const both=q.neighbors(["a","a"],{direction:"both",depth:1});
  assert.equal(both.roots.length,1);assert.equal(new Set(both.edges.map(e=>e.id)).size,both.edges.length);
});
test("filters are explicit and structural/CFG edges never leak into calls",()=>{
  const q=new GraphQuery(graph());
  const v=q.neighbors(["a"],{depth:10,filter:{includeTests:false,includeBoundaries:false,resolutions:["resolved"]}});
  assert.deepEqual(v.nodes.map(n=>n.id),["a","b","c"]);assert.ok(v.edges.every(e=>e.kind==="calls"));
  assert.deepEqual(q.neighbors(["a"],{mode:"dependencies"}).edges.map(e=>e.id),["07"]);
  assert.throws(()=>q.neighbors(["a"],{filter:{edgeKinds:["control_next"]}}),QueryError);
  assert.throws(()=>q.neighbors(["missing"]),QueryError);
  assert.throws(()=>q.neighbors(["a"],{filter:{pathPrefix:"../src"}}),QueryError);
});
test("budgets truncate explicitly; never include dangling edges",()=>{
  const q=new GraphQuery(graph());
  for(const budget of [{maxNodes:2},{maxEdges:1},{maxScanned:1}]){
    const v=q.neighbors(["a"],{depth:5,budget});assert.equal(v.truncated,true);assert.ok(v.truncationReason);
    const ids=new Set(v.nodes.map(n=>n.id));assert.ok(v.edges.every(e=>ids.has(e.fromId)&&ids.has(e.toId)));
  }
  assert.throws(()=>q.neighbors(["a"],{depth:-1}),QueryError);
});
test("path is directed, shortest, bounded, and distinguishes not-found",()=>{
  const q=new GraphQuery(graph());
  const p=q.path("a","c");
  assert.equal(p.status,"found");assert.deepEqual(p.nodes.map(n=>n.id),["a","b","c"]);assert.equal(p.edges.length,2);
  assert.equal(q.path("a","c",{maxDepth:1}).status,"not_found_within_depth");
  assert.equal(q.path("a","c",{budget:{maxNodes:1}}).status,"truncated");
  assert.equal(q.path("a","a").edges.length,0);
  assert.equal(q.path("c","a").status,"not_found_within_depth");
  assert.equal(q.path("a","c",{mode:"dependencies"}).edges.length,1);
});
test("CFG and diagnostics are snapshot scoped; outputs cannot mutate index",()=>{
  const original=graph(),q=new GraphQuery(original);original.symbols[0]!.name="mutated";
  const cfg=q.cfg("a");assert.equal(cfg.snapshotId,"snap1");assert.equal(cfg.nodes.length,2);assert.equal(cfg.edges.length,1);
  cfg.nodes[0]!.label="mutated";assert.equal(q.cfg("a").nodes[0]?.label,"Entry");
  assert.equal(q.cfg("b").status,"unavailable");assert.equal(q.diagnostics({severity:"warning"}).total,1);
  assert.equal(q.search("run").total,1);
});

test("file aggregation preserves occurrence cardinality and evidence",()=>{
  const g=graph();
  const extra={...g.edges.find(e=>e.id==="05")!,id:"09"};
  g.edges.push(extra);
  const q=new GraphQuery(g);
  const files=q.fileGraph({mode:"calls"});
  assert.equal(files.files.length,2);assert.equal(files.groups.length,1);
  assert.equal(files.groups[0]?.count,2);
  assert.deepEqual(files.groups[0]?.edgeIds,["05","09"]);
  assert.equal(files.edges.length,2);
  assert.equal(q.fileGraph({mode:"calls",budget:{maxEdges:1}}).truncationReason,"edge_budget");
  assert.equal(q.fileGraph({mode:"calls",filter:{includeTests:false}}).groups.length,0);
  assert.doesNotThrow(()=>q.assertSnapshot("snap1"));
  assert.throws(()=>q.assertSnapshot("old"),QueryError);
});

test("entry catalog filters and pages deterministically; integration mode isolates contract edges",()=>{
  const g=graph();
  const base=g.symbols[0]!;
  g.symbols.push({...base,id:"entry-a",kind:"entry",name:"GET /orders",qualifiedName:"GET /orders",attributes:{framework:"express",entryType:"http",method:"GET"}});
  g.symbols.push({...base,id:"entry-b",kind:"entry",name:"POST /orders",qualifiedName:"POST /orders",attributes:{framework:"fastapi",entryType:"http",method:"POST"}});
  g.edges.push({...g.edges[0]!,id:"entry-handle",fromId:"entry-a",toId:base.id,kind:"handles",resolution:"inferred"});
  g.edges.push({...g.edges[0]!,id:"http-link",fromId:base.id,toId:"entry-b",kind:"http_candidate",resolution:"inferred"});
  const q=new GraphQuery(g);
  const page=q.entries({limit:1});assert.equal(page.total,2);assert.equal(page.items[0]?.symbol.id,"entry-a");assert.ok(page.cursor);
  assert.equal(page.items[0]?.handlerCount,1);
  assert.equal(q.entries({limit:1,cursor:page.cursor!}).items[0]?.symbol.id,"entry-b");
  assert.throws(()=>q.entries({framework:"fastapi",cursor:page.cursor!}),QueryError);
  assert.equal(q.entries({framework:"fastapi",method:"POST",query:"orders"}).total,1);
  assert.equal(q.entries({entryType:"task"}).total,0);
  const flow=q.neighbors(["entry-a"],{mode:"integrations",depth:3});
  assert.deepEqual(flow.edges.map(e=>e.kind).sort(),["handles","http_candidate"]);
  assert.equal(q.path("entry-a","entry-b",{mode:"integrations"}).status,"found");
  assert.equal(q.neighbors(["entry-a"],{mode:"dependencies"}).edges.length,0);
});

test("precomputed search ranking and pagination match independent reference across broad and Unicode queries",()=>{
  const g=graph(),base=g.symbols[0]!;
  for(let i=0;i<217;i++){
    const name=["save","SAVE","saver","preSave","other","ＳＡＶＥ"][i%6]!;
    g.symbols.push({...base,id:"extra-"+i,name,qualifiedName:(i%2?"save.":"other.")+name+"."+i,fileId:i%3?"f1":"f2"});
  }
  const normalize=(s:string)=>s.normalize("NFKC").toLowerCase();
  const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
  const q=new GraphQuery(g);
  for(const raw of ["save","ＳＡＶＥ","src save","other","f1","a.ts","none"]){
    const term=normalize(raw),tokens=term.split(/\s+/);
    const expected=g.symbols.flatMap(symbol=>{
      const source=g.sources.find(s=>s.fileId===symbol.fileId)!;
      const name=normalize(symbol.name),qualified=normalize(symbol.qualifiedName),path=normalize(source.relativePath);
      if(!tokens.every(t=>name.includes(t)||qualified.includes(t)||path.includes(t)))return [];
      const score=name===term?0:qualified===term?1:name.startsWith(term)?2:name.includes(term)?3:qualified.includes(term)?4:5;
      return [{symbol,source,score}];
    }).sort((a,b)=>a.score-b.score||cmp(a.symbol.qualifiedName,b.symbol.qualifiedName)||cmp(a.symbol.id,b.symbol.id));
    const actual:typeof expected=[];let cursor:string|undefined;
    do{
      const page=q.search(raw,{limit:7,...(cursor?{cursor}:{})});
      assert.equal(page.total,expected.length);actual.push(...page.items);cursor=page.cursor??undefined;
    }while(cursor);
    assert.deepEqual(actual,expected);
  }
});
