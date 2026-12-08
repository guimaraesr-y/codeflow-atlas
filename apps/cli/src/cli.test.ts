import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
const main=fileURLToPath(new URL("./main.js",import.meta.url));
function cli(...args:string[]) { return spawnSync(process.execPath,[main,...args],{encoding:"utf8",timeout:10000}); }
test("help explicitly distinguishes foundation",()=>{
  const r=cli("--help"); assert.equal(r.status,0); assert.match(r.stdout,/not implemented yet/);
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
