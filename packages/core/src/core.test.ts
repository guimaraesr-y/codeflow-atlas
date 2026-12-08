import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discover,indexWorkspace } from "./index.js";
import { runStaticWorker, WorkerFailure } from "./worker-runner.js";
function temp(t:TestContext) {
  const p=mkdtempSync(join(tmpdir(),"codeflow-test-"));t.after(()=>rmSync(p,{recursive:true,force:true}));return p;
}
test("discovery: nested ignore, hard exclusions, UTF-8, budget, no target writes",t=>{
  const p=temp(t);
  mkdirSync(join(p,"src"));mkdirSync(join(p,"node_modules"));
  writeFileSync(join(p,".gitignore"),"ignored.ts\n");
  writeFileSync(join(p,"src",".gitignore"),"omit.ts\n");
  for(const f of ["ignored.ts","src/omit.ts","node_modules/dependency.ts",".env.ts","credentials.ts"]) writeFileSync(join(p,f),"throw new Error('do not execute')");
  const body="export function café(){ return 1; }";
  writeFileSync(join(p,"src","ok.ts"),body);
  writeFileSync(join(p,"src","invalid.js"),Buffer.from([255,254]));
  const d=discover(p);
  assert.deepEqual(d.files.map(f=>f.source.relativePath),["src/invalid.js","src/ok.ts"]);
  assert.equal(d.files[0]?.source.parseStatus,"failed");
  assert.equal(readFileSync(join(p,"src","ok.ts"),"utf8"),body);
  assert.equal(discover(p,{maxFileBytes:8}).partial,true);
});
test("symlink and junction escape is not followed",t=>{
  const p=temp(t),outside=temp(t);
  writeFileSync(join(outside,"outside.ts"),"export function secret(){}");
  symlinkSync(outside,join(p,"link"),process.platform==="win32"?"junction":"dir");
  const d=discover(p);assert.equal(d.files.length,0);assert.ok(d.diagnostics.some(x=>x.code==="LINK_SKIPPED"));
});
test("mixed fixture: real call, Python pending, repeatable snapshot",()=>{
  const p=resolve(import.meta.dirname,"../../../fixtures/mixed");
  const a=indexWorkspace(p), b=indexWorkspace(p);
  assert.equal(a.snapshot.id,b.snapshot.id);
  assert.equal(a.snapshot.status,"partial");
  assert.equal(a.snapshot.coverage.skipped,1);
  const create=a.symbols.find(s=>s.name==="createOrder"),save=a.symbols.find(s=>s.name==="save");
  assert.ok(create&&save);
  assert.ok(a.edges.some(e=>e.kind==="calls"&&e.fromId===create.id&&e.toId===save.id&&e.resolution==="resolved"));
  assert.deepEqual(a.edges,b.edges);
});

test("directory entries budget bounds unrelated files",t=>{
  const p=temp(t); for(let i=0;i<8;i++) writeFileSync(join(p,i+".txt"),"x");
  const d=discover(p,{maxEntries:3});
  assert.equal(d.partial,true); assert.ok(d.diagnostics.some(x=>x.code==="ENTRY_LIMIT"));
});

test("target top-level code is never executed",t=>{
  const p=temp(t), sentinel=join(p,"sentinel.txt");
  writeFileSync(join(p,"attack.cjs"),"require('node:fs').writeFileSync("+JSON.stringify(sentinel)+",'executed');");
  const g=indexWorkspace(p);
  assert.equal(g.snapshot.status,"complete");
  assert.equal(existsSync(sentinel),false);
});

test("static worker validates protocol and applies timeout/input budgets",t=>{
  const p=temp(t);
  writeFileSync(join(p,"f.ts"),"export function f(){}");
  const d=discover(p);
  const result=runStaticWorker(d.files,d.configs);
  assert.ok(result.symbols.some(s=>s.name==="f"));
  assert.throws(()=>runStaticWorker(d.files,d.configs,{maxInputBytes:10}),(err:unknown)=>err instanceof WorkerFailure&&err.code==="WORKER_INPUT_LIMIT");
  assert.throws(()=>runStaticWorker(d.files,d.configs,{timeoutMs:1}),(err:unknown)=>err instanceof WorkerFailure&&err.code==="WORKER_TIMEOUT");
});
