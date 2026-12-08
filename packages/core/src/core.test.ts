import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discover,indexWorkspace } from "./index.js";
import { runStaticWorker, runPythonWorker, WorkerFailure } from "./worker-runner.js";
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
test("mixed fixture: real calls in both languages, repeatable snapshot",()=>{
  const p=resolve(import.meta.dirname,"../../../fixtures/mixed");
  const a=indexWorkspace(p), b=indexWorkspace(p);
  assert.equal(a.snapshot.id,b.snapshot.id);
  assert.equal(a.snapshot.status,"complete");
  assert.equal(a.snapshot.coverage.parsed,3);
  const receipt=a.symbols.find(s=>s.name==="send_receipt"), format=a.symbols.find(s=>s.name==="format_receipt");
  assert.ok(receipt&&format);
  assert.ok(a.edges.some(e=>e.kind==="calls"&&e.fromId===receipt.id&&e.toId===format.id&&e.resolution==="resolved"));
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

test("Python: relative imports, aliases, src layout, methods, async and lexical scopes",t=>{
  const p=temp(t);
  mkdirSync(join(p,"src","pkg"),{recursive:true});
  writeFileSync(join(p,"src","pkg","__init__.py"),"");
  writeFileSync(join(p,"src","pkg","repo.py"),"async def save(): pass\n");
  writeFileSync(join(p,"src","pkg","service.py"),[
    "from .repo import save as persist",
    "class Service:",
    "    async def run(self):",
    "        await persist()",
    "        self.format()",
    "    def format(self): pass",
    "async def entry():",
    "    s=Service()",
    "    await s.run()",
    "def shadow(persist):",
    "    persist()",
  ].join("\n"));
  const g=indexWorkspace(p);
  assert.equal(g.snapshot.status,"complete",JSON.stringify(g.diagnostics));
  const sym=(name:string)=>g.symbols.find(s=>s.name===name)?.id;
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.fromId===sym("run")&&e.toId===sym("save")&&e.resolution==="resolved"));
  assert.ok(g.edges.some(e=>e.kind==="awaits"&&e.toId===sym("save")));
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.fromId===sym("run")&&e.toId===sym("format")&&e.resolution==="inferred"));
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.fromId===sym("entry")&&e.toId===sym("run")&&e.resolution==="inferred"));
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.fromId===sym("shadow")&&e.resolution==="unresolved"));
});
test("Python: syntax recovery, UTF-16 positions, no execution and mutation safety",t=>{
  const p=temp(t),sentinel=join(p,"executed.txt");
  writeFileSync(join(p,"bad.py"),"def broken(\n");
  writeFileSync(join(p,"good.py"),[
    "from pathlib import Path",
    "Path("+JSON.stringify(sentinel)+").write_text('executed')",
    "def fn(): pass",
    "def run():",
    "    '😀'; fn()",
    "def mutable():",
    "    global fn",
    "    fn = lambda: None",
    "    fn()",
  ].join("\n"));
  const g=indexWorkspace(p);
  assert.equal(g.snapshot.status,"partial");assert.equal(g.snapshot.coverage.failed,1);
  assert.equal(existsSync(sentinel),false);
  const fn=g.symbols.find(s=>s.name==="fn");assert.ok(fn);
  assert.ok(!g.edges.some(e=>e.kind==="calls"&&e.toId===fn.id&&e.resolution==="resolved"));
  const ev=g.edges.find(e=>e.kind==="calls"&&e.evidence[0]?.span.start.line===5)?.evidence[0];
  assert.equal(ev?.span.start.column,11);
  const d=discover(p);assert.throws(()=>runPythonWorker(d.files,{maxInputBytes:10}), (err:unknown)=>err instanceof WorkerFailure&&err.code==="WORKER_INPUT_LIMIT");
});
test("Python synthetic oracle: 260 annotated sites",t=>{
  const p=temp(t);
  const expected:{path:string;line:number;name?:string}[]=[];
  for(let i=0;i<20;i++){
    const file="case"+i+".py";
    const lines=["def a(): pass","def b(): pass","def rec(): rec()","def run(unknown):","    a()","    b()","    a()","    def local(): pass","    local()","    def nested(): a()","    nested()","    a()","    b()","    unknown()","    import external_module","    external_module.f()","    f = a","    f()","    x = b; x = a; x()"];
    writeFileSync(join(p,file),lines.join("\n"));
    for(const [line,name] of [[3,"rec"],[5,"a"],[6,"b"],[7,"a"],[9,"local"],[10,"a"],[11,"nested"],[12,"a"],[13,"b"],[14],[16],[18],[19]] as [number,string?][]){
      expected.push({path:file,line,...(name?{name}:{})});
    }
  }
  const g=indexWorkspace(p),sources=new Map(g.sources.map(s=>[s.fileId,s.relativePath])),symbols=new Map(g.symbols.map(s=>[s.id,s]));
  const actual=new Map<string,string[]>();
  for(const edge of g.edges.filter(e=>e.kind==="calls"&&e.resolution==="resolved")){
    const ev=edge.evidence[0]!,key=sources.get(ev.fileId)+":"+ev.span.start.line;
    const names=actual.get(key)??[];names.push(symbols.get(edge.toId)?.name??"?");actual.set(key,names);
  }
  let tp=0,fp=0,fn=0;
  for(const e of expected){
    const k=e.path+":"+e.line, found=actual.get(k)??[],correct=found.filter(n=>n===e.name).length;
    if(e.name&&correct===1)tp++;else if(e.name)fn++;
    fp+=found.length-correct;actual.delete(k);
  }
  for(const x of actual.values())fp+=x.length;
  console.log("python oracle: sites="+expected.length+" tp="+tp+" fp="+fp+" fn="+fn);
  assert.equal(expected.length,260);assert.equal(fp,0);assert.equal(fn,0);assert.equal(tp,180);
});

test("Python: deferred annotations, lambda and inherited methods remain conservative",t=>{
  const p=temp(t);
  writeFileSync(join(p,"f.py"),[
    "from __future__ import annotations",
    "def annotation(): pass",
    "class Base:",
    "    def method(self): pass",
    "class Child(Base):",
    "    def run(self, x: annotation()) -> annotation():",
    "        value: annotation() = 1",
    "        self.method()",
    "        f=lambda: None",
    "        f()",
  ].join("\n"));
  const g=indexWorkspace(p), sym=(name:string)=>g.symbols.find(s=>s.name===name)?.id;
  assert.equal(g.snapshot.status,"complete",JSON.stringify(g.diagnostics));
  assert.ok(!g.edges.some(e=>e.kind==="calls"&&e.toId===sym("annotation")));
  assert.ok(g.edges.some(e=>e.kind==="extends"&&e.fromId===sym("Child")&&e.toId===sym("Base")));
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.toId===sym("method")&&e.resolution==="inferred"));
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.toId===sym("<lambda>")&&e.resolution==="inferred"));
});
test("Python: colliding modules are not arbitrarily resolved",t=>{
  const p=temp(t);mkdirSync(join(p,"src"));
  writeFileSync(join(p,"lib.py"),"def f(): pass");
  writeFileSync(join(p,"src","lib.py"),"def f(): pass");
  writeFileSync(join(p,"entry.py"),"from lib import f\nf()");
  const g=indexWorkspace(p);
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.resolution==="unresolved"));
  assert.ok(!g.edges.some(e=>e.kind==="calls"&&e.resolution==="resolved"));
});
