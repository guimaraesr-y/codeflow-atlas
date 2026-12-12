import { test } from "node:test";
import assert from "node:assert/strict";
import { Graph, Span, Source, Edge, assertValidatedGraphRelations } from "./index.js";
const hash = "a".repeat(64);
const span = {start:{line:1,column:1},end:{line:1,column:3}};
const source = {fileId:"f",relativePath:"src/a.ts",language:"typescript",contentHash:hash,encoding:"utf-8",size:42,parseStatus:"parsed"};
const node = {id:"s",fileId:"f",kind:"function",name:"a",qualifiedName:"a",parentId:null,span,attributes:{}};
const edge = {id:"e",fromId:"s",toId:"s",kind:"calls",resolution:"resolved",attributes:{},evidence:[{fileId:"f",sourceHash:hash,span,ruleId:"A-05",adapterVersion:"1",rationale:"recursive binding"}]};
function fixture() { return {snapshot:{id:"snap",schemaVersion:1,analyzerVersion:"0.1",configHash:hash,manifestHash:hash,dirty:false,createdAt:"2026-12-08T00:00:00Z",status:"complete",coverage:{eligible:1,parsed:1,partial:0,failed:0,skipped:0}},sources:[source],symbols:[node],boundaries:[],controls:[],edges:[edge],diagnostics:[]}; }
test("valid recursive graph",()=>assert.equal(Graph.parse(fixture()).edges.length,1));
test("invalid spans and paths",()=>{
  assert.equal(Span.safeParse({start:{line:2,column:1},end:{line:1,column:1}}).success,false);
  for(const relativePath of ["../a.ts","/a.ts","C:/a.ts","a/../b.ts","a//b.ts","a\\b.ts"]) assert.equal(Source.safeParse({...source,relativePath}).success,false,relativePath);
});
test("reject dangling endpoints, duplicate IDs, stale evidence",()=>{
  assert.equal(Graph.safeParse({...fixture(),edges:[{...edge,toId:"missing"}]}).success,false);
  assert.equal(Graph.safeParse({...fixture(),symbols:[node,node]}).success,false);
  assert.equal(Graph.safeParse({...fixture(),sources:[{...source,contentHash:"b".repeat(64)}]}).success,false);
});
test("reject parent cycles and coverage not matching sources",()=>{
  const g=fixture();
  assert.equal(Graph.safeParse({...g,symbols:[{...node,parentId:"other"},{...node,id:"other",parentId:"s"}]}).success,false);
  assert.equal(Graph.safeParse({...g,snapshot:{...g.snapshot,coverage:{eligible:2,parsed:2,partial:0,failed:0,skipped:0}}}).success,false);
});
test("ambiguous edge needs candidate group",()=>assert.equal(Edge.safeParse({...edge,resolution:"ambiguous"}).success,false));
test("reject incompatible schema and inconsistent coverage",()=>{
  const g=fixture();
  assert.equal(Graph.safeParse({...g,snapshot:{...g.snapshot,schemaVersion:2}}).success,false);
  assert.equal(Graph.safeParse({...g,snapshot:{...g.snapshot,coverage:{...g.snapshot.coverage,eligible:3}}}).success,false);
});

test("relational validation rejects cross-category and repeated edge IDs",()=>{
  const g=Graph.parse(fixture());
  assert.doesNotThrow(()=>assertValidatedGraphRelations(g));
  for(const bad of [
    {...g,edges:[{...g.edges[0]!,id:"f"}]},
    {...g,edges:[g.edges[0]!,g.edges[0]!]},
    {...g,boundaries:[{id:"s",kind:"unresolved" as const,label:"x",reason:"x"}]},
    {...g,sources:[g.sources[0]!,{...g.sources[0]!,fileId:"different"}]},
  ]){
    assert.equal(Graph.safeParse(bad).success,false);
    assert.throws(()=>assertValidatedGraphRelations(bad));
  }
  assert.equal(Graph.safeParse({...g,edges:[{...g.edges[0]!,attributes:{bad:undefined}}]}).success,false);
});
