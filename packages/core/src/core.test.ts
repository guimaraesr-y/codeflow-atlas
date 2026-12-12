import {readIndexedSource} from "./discovery.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync, existsSync, realpathSync, renameSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discover,indexWorkspace } from "./index.js";
import { runStaticWorker, runPythonWorker, verified, WorkerFailure } from "./worker-runner.js";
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
  assert.deepEqual(d.files.map(f=>f.source.relativePath),["src/invalid.js","src/ok.ts"],JSON.stringify(d.diagnostics));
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

test("CFG: short circuit, returns and finally preserve transfers in JS/TS/Python",t=>{
  const p=temp(t);
  const tsCode=[
    "function f(a,b){",
    "  try {",
    "    if(a && b()) return 1;",
    "    throw 2;",
    "  } finally {",
    "    cleanup();",
    "  }",
    "}",
  ].join("\n");
  const pyCode=[
    "def f(a,b):",
    "    try:",
    "        if a and b(): return 1",
    "        raise ValueError()",
    "    finally:",
    "        cleanup()",
  ].join("\n");
  writeFileSync(join(p,"a.ts"),tsCode);writeFileSync(join(p,"b.js"),tsCode);writeFileSync(join(p,"c.py"),pyCode);
  const g=indexWorkspace(p);
  assert.equal(g.snapshot.status,"complete",JSON.stringify(g.diagnostics));
  for(const owner of g.symbols.filter(s=>s.name==="f")){
    const nodes=g.controls.filter(n=>n.ownerSymbolId===owner.id), ids=new Set(nodes.map(n=>n.id));
    const edges=g.edges.filter(e=>ids.has(e.fromId));
    const byId=new Map(nodes.map(n=>[n.id,n]));
    const entry=nodes.find(n=>n.kind==="entry")!, normal=nodes.find(n=>n.label==="Normal exit")!, exceptional=nodes.find(n=>n.label==="Exceptional exit")!;
    const ret=nodes.find(n=>n.kind==="return")!, thr=nodes.find(n=>n.kind==="throw")!;
    assert.ok(entry&&normal&&exceptional&&ret&&thr);
    assert.equal(owner.attributes.cfgStatus,"complete");
    const successors=(id:string,kind?:string)=>edges.filter(e=>e.fromId===id&&(!kind||e.kind===kind)).map(e=>byId.get(e.toId)!);
    const branches=nodes.filter(n=>n.kind==="branch");
    assert.equal(branches.length,2);
    assert.ok(branches.some(n=>successors(n.id,"control_true").some(v=>v.kind==="branch")));
    const afterRet=successors(ret.id,"control_next");
    const afterThrow=successors(thr.id,"control_exception");
    assert.equal(afterRet.length,1);assert.equal(afterThrow.length,1);
    assert.equal(afterRet[0]?.kind,"call");assert.equal(afterThrow[0]?.kind,"call");
    assert.notEqual(afterRet[0]?.id,afterThrow[0]?.id);
    assert.equal(successors(afterRet[0]!.id,"control_next")[0]?.id,normal.id);
    assert.equal(successors(afterThrow[0]!.id,"control_next")[0]?.id,exceptional.id);
    assert.ok(edges.every(e=>e.evidence[0]?.fileId===owner.fileId));
  }
});
test("CFG: Python loop else, continue and break route differently",t=>{
  const p=temp(t);writeFileSync(join(p,"a.py"),[
    "def f(items):","    for x in items:","        if x: break","        continue",
    "    else:","        exhausted()","    after()",
  ].join("\n"));
  const g=indexWorkspace(p);const f=g.symbols.find(s=>s.name==="f")!;
  const nodes=g.controls.filter(n=>n.ownerSymbolId===f.id);
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const next=(id:string,kind:string)=>g.edges.filter(e=>e.fromId===id&&e.kind===kind).map(e=>byId.get(e.toId)!);
  const loop=nodes.find(n=>n.kind==="loop")!,brk=nodes.find(n=>n.label==="Break")!,cont=nodes.find(n=>n.label==="Continue")!;
  assert.equal(next(brk.id,"control_next")[0]?.span?.start.line,7);
  assert.equal(next(cont.id,"control_next")[0]?.id,loop.id);
  assert.equal(next(loop.id,"control_false")[0]?.span?.start.line,6);
});
test("CFG: switch fallthrough, finally override and unsupported constructs",t=>{
  const p=temp(t);writeFileSync(join(p,"a.ts"),[
    "function f(x){ switch(x){ case 1: a(); case 2: b(); break; default: c(); } d(); }",
    "function override(){ try { return 1; } finally { return 2; } }",
    "function unknown(){ outer: while(true){break outer;} }",
    "function nested(){ call(a && b()); }",
  ].join("\n"));
  const g=indexWorkspace(p);
  const sym=(name:string)=>g.symbols.find(s=>s.name===name)!;
  const nodes=g.controls.filter(n=>n.ownerSymbolId===sym("f").id);
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const calls=nodes.filter(n=>n.kind==="call").sort((a,b)=>a.span!.start.column-b.span!.start.column);
  const next=(id:string)=>g.edges.filter(e=>e.fromId===id&&e.kind==="control_next").map(e=>byId.get(e.toId)!);
  assert.equal(calls.length,4);
  assert.equal(next(calls[0]!.id)[0]?.id,calls[1]?.id);
  assert.equal(next(calls[1]!.id)[0]?.label,"Break");
  assert.equal(sym("unknown").attributes.cfgStatus,"partial");
  assert.ok(g.controls.some(n=>n.ownerSymbolId===sym("unknown").id&&n.kind==="unsupported"));
  assert.equal(sym("nested").attributes.cfgStatus,"partial");
  const override=g.controls.filter(n=>n.ownerSymbolId===sym("override").id);
  const initial=override.filter(n=>n.kind==="return").sort((a,b)=>a.span!.start.column-b.span!.start.column)[0]!;
  const target=g.edges.find(e=>e.fromId===initial.id&&e.kind==="control_next")!;
  assert.notEqual(override.find(n=>n.id===target.toId)?.kind,"exit");
});
test("CFG: per-function limit retains symbol and other functions",t=>{
  const p=temp(t);writeFileSync(join(p,"a.ts"),"function huge(){"+ "f();".repeat(2100)+"} function small(){return 1;}");
  const g=indexWorkspace(p);
  const huge=g.symbols.find(s=>s.name==="huge")!,small=g.symbols.find(s=>s.name==="small")!;
  assert.equal(huge.attributes.cfgStatus,"unavailable");
  assert.equal(small.attributes.cfgStatus,"complete");
  assert.ok(!g.controls.some(n=>n.ownerSymbolId===huge.id));
  assert.ok(g.controls.some(n=>n.ownerSymbolId===small.id));
  assert.ok(g.diagnostics.some(d=>d.code==="CFG_LIMIT"));
});

test("Python framework routes from verified imports and lexical factory bindings",t=>{
  const p=temp(t);
  writeFileSync(join(p,"api.py"),[
    "from fastapi import FastAPI as API, APIRouter",
    "from flask import Flask, Blueprint",
    "app = API()",
    "router = APIRouter(prefix='/v1')",
    "flask = Flask(__name__)",
    "bp = Blueprint('b', __name__, url_prefix='/shop')",
    "@app.get('/health')",
    "def health(): pass",
    "@router.post('/orders')",
    "async def order(): save()",
    "def save(): pass",
    "@flask.route('/home', methods=['GET','POST'])",
    "def home(): pass",
    "@bp.get('/items')",
    "def items(): pass",
    "class Fake:",
    "    def get(self, x): return lambda f: f",
    "fake = Fake()",
    "@fake.get('/no')",
    "def no(): pass",
    "path = '/dynamic'",
    "@app.get(path)",
    "def dynamic(): pass",
  ].join("\n"));
  const g=indexWorkspace(p);assert.equal(g.snapshot.status,"complete",JSON.stringify(g.diagnostics));
  assert.deepEqual(g.symbols.filter(s=>s.kind==="entry").map(s=>s.name).sort(),
    ["GET /health","GET /home","GET /shop/items","POST /home","POST /v1/orders"]);
  assert.ok(g.edges.filter(e=>e.kind==="handles").every(e=>e.resolution==="inferred"));
  const order=g.symbols.find(s=>s.name==="POST /v1/orders")!;
  assert.ok(g.edges.some(e=>e.fromId===order.id&&e.kind==="handles"&&e.toId===g.symbols.find(s=>s.name==="order")?.id));
});
test("Django URLconf binds imported view; Celery dispatch uses task entry",t=>{
  const p=temp(t);
  writeFileSync(join(p,"views.py"),"def view(request): pass\n");
  writeFileSync(join(p,"urls.py"),"from django.urls import path as route\nfrom views import view\nurlpatterns=[route('orders/',view),route('unknown/', missing)]\n");
  writeFileSync(join(p,"tasks.py"),[
    "from celery import shared_task as task, Celery",
    "app = Celery('demo')",
    "@task(name='mail.send')",
    "def mail(): pass",
    "@app.task",
    "def clean(): pass",
    "def run(): mail.delay(); clean.apply_async()",
  ].join("\n"));
  const g=indexWorkspace(p);assert.equal(g.snapshot.status,"complete",JSON.stringify(g.diagnostics));
  const entry=g.symbols.filter(s=>s.kind==="entry");
  assert.deepEqual(entry.map(s=>s.name).sort(),["ANY /orders/","ANY /unknown/","TASK clean","TASK mail.send"]);
  const route=entry.find(s=>s.name==="ANY /orders/")!;
  assert.ok(g.edges.some(e=>e.fromId===route.id&&e.kind==="handles"&&e.toId===g.symbols.find(s=>s.name==="view")?.id));
  const run=g.symbols.find(s=>s.name==="run")!;
  assert.equal(g.edges.filter(e=>e.fromId===run.id&&e.kind==="emits"&&entry.some(s=>s.id===e.toId)).length,2);
  assert.ok(g.edges.some(e=>e.kind==="handles"&&e.resolution==="unresolved"));
});
test("Python framework negatives: local shadow modules, reassignment, conditional imports",t=>{
  const p=temp(t);
  writeFileSync(join(p,"fastapi.py"),"class FastAPI: pass");
  writeFileSync(join(p,"a.py"),[
    "from fastapi import FastAPI",
    "from flask import Flask",
    "a=FastAPI()",
    "@a.get('/fake')",
    "def one(): pass",
    "b=Flask(__name__)",
    "b=object()",
    "@b.get('/fake2')",
    "def two(): pass",
    "if flag:",
    "    from celery import shared_task",
    "@shared_task",
    "def three(): pass",
  ].join("\n"));
  const g=indexWorkspace(p);
  assert.equal(g.symbols.filter(s=>s.kind==="entry").length,0);
});

test("HTTP cross-language exact contract: configured origin and service root, both directions",t=>{
  const p=temp(t);
  mkdirSync(join(p,"front"));mkdirSync(join(p,"back"));mkdirSync(join(p,"other"));
  writeFileSync(join(p,"front","app.ts"),[
    "import express from 'express'; const app=express();",
    "app.get('/ping',()=>{});",
    "export function send(){return fetch('https://api.example.test/orders',{method:'POST'});}",
    "export function unrelated(){return fetch('https://wrong.example.test/orders',{method:'POST'});}",
  ].join("\n"));
  writeFileSync(join(p,"back","api.py"),[
    "from fastapi import FastAPI",
    "import requests as req",
    "app=FastAPI()",
    "@app.post('/orders')",
    "def order(): pass",
    "def ping(): return req.get('http://frontend.test/ping')",
  ].join("\n"));
  writeFileSync(join(p,"other","api.py"),"from fastapi import FastAPI\napp=FastAPI()\n@app.post('/orders')\ndef wrong(): pass");
  const noConfig=indexWorkspace(p);
  const ids=new Set(noConfig.symbols.map(s=>s.id));
  assert.equal(noConfig.edges.filter(e=>e.kind==="http_candidate"&&ids.has(e.toId)).length,0);
  writeFileSync(join(p,"codeflow.config.json"),JSON.stringify({services:[
    {origin:"https://api.example.test",root:"back"},{origin:"http://frontend.test",root:"front"},
  ]}));
  const g=indexWorkspace(p);assert.equal(g.snapshot.status,"complete",JSON.stringify(g.diagnostics));
  const symbols=new Map(g.symbols.map(s=>[s.id,s]));
  const links=g.edges.filter(e=>e.kind==="http_candidate"&&symbols.has(e.toId));
  assert.equal(links.length,2);
  assert.ok(links.every(e=>e.resolution==="inferred"&&e.evidence.length===2));
  assert.ok(links.some(e=>symbols.get(e.fromId)?.name==="send"&&symbols.get(e.toId)?.name==="POST /orders"));
  assert.ok(links.some(e=>symbols.get(e.fromId)?.name==="ping"&&symbols.get(e.toId)?.name==="GET /ping"));
  assert.ok(!links.some(e=>symbols.get(e.fromId)?.name==="unrelated"));
  const back=g.sources.find(s=>s.relativePath==="back/api.py")!;
  assert.ok(links.some(e=>symbols.get(e.toId)?.fileId===back.fileId));
});
test("HTTP ambiguity, exact path, shadowed clients and unsupported contracts",t=>{
  const p=temp(t);
  writeFileSync(join(p,"client.ts"),[
    "export function a(){fetch('http://api.test/x');}",
    "export function b(){fetch('http://api.test/x/');}",
    "export function c(fetch:any){fetch('http://api.test/x');}",
    "export function d(){fetch('http://api.test/x',{...opts});}",
    "export function e(){fetch('http://api.test/x?token=secret');}",
    "export function f(){fetch('http://api.test/x',{method:'POST'});}",
  ].join("\n"));
  writeFileSync(join(p,"a.py"),"from flask import Flask\napp=Flask(__name__)\n@app.get('/x')\ndef first(): pass");
  writeFileSync(join(p,"b.py"),"from fastapi import FastAPI\napp=FastAPI()\n@app.get('/x')\ndef second(): pass");
  writeFileSync(join(p,"codeflow.config.json"),JSON.stringify({services:[{origin:"http://api.test",root:"."}]}));
  const g=indexWorkspace(p),symbols=new Map(g.symbols.map(s=>[s.id,s]));
  const links=g.edges.filter(e=>e.kind==="http_candidate"&&symbols.has(e.toId));
  assert.equal(links.length,2);
  assert.ok(links.every(e=>e.resolution==="ambiguous"&&symbols.get(e.fromId)?.name==="a"));
  assert.equal(new Set(links.map(e=>e.candidateGroupId)).size,1);
  assert.ok(!g.boundaries.filter(b=>b.kind==="http").some(b=>JSON.stringify(b).includes("secret")));
  writeFileSync(join(p,"codeflow.config.json"),JSON.stringify({services:[{origin:"http://api.test",root:"../escape"}]}));
  const bad=indexWorkspace(p);
  assert.equal(bad.snapshot.status,"partial");
  assert.ok(bad.diagnostics.some(d=>d.code==="INTEGRATION_CONFIG_INVALID"));
  assert.equal(bad.edges.filter(e=>e.kind==="http_candidate"&&symbols.has(e.toId)).length,0);
});

test("source inspector verifies indexed identity, content hash and traversal rejection",t=>{
  const p=temp(t);const file=join(p,"a.ts");
  writeFileSync(file,"function a(){}");
  const g=indexWorkspace(p),source=g.sources[0]!;
  assert.equal(readIndexedSource(p,source),"function a(){}");
  assert.throws(()=>readIndexedSource(p,{...source,relativePath:"../a.ts"}));
  writeFileSync(file,"function b(){}");
  assert.throws(()=>readIndexedSource(p,source));
});

test("canonical path checks preserve Unicode paths and reject an indexed directory replaced by a junction",t=>{
  const root=realpathSync(temp(t)),outside=realpathSync(temp(t));
  const dir=join(root,"módulo com espaços"),old=join(root,"old");
  mkdirSync(dir);const content="export function a(){}";
  writeFileSync(join(dir,"a.ts"),content);
  writeFileSync(join(outside,"a.ts"),content);
  const g=indexWorkspace(root),source=g.sources.find(s=>s.relativePath==="módulo com espaços/a.ts")!;
  assert.ok(source);assert.equal(readIndexedSource(root,source),content);
  renameSync(dir,old);
  symlinkSync(outside,dir,process.platform==="win32"?"junction":"dir");
  // Even identical bytes outside the root cannot satisfy the indexed source check.
  assert.throws(()=>readIndexedSource(root,source));
  const result=discover(root);
  assert.ok(result.diagnostics.some(d=>d.code==="LINK_SKIPPED"));
  assert.ok(!result.files.some(f=>f.source.relativePath.startsWith("módulo com espaços/")));
});

test("hard-linked source and configuration are refused, including an indexed file linked after analysis",t=>{
  const root=realpathSync(temp(t)),outside=realpathSync(temp(t));
  const file=join(root,"a.ts"),content="export function a(){}";
  writeFileSync(file,content);
  const graph=indexWorkspace(root),source=graph.sources[0]!;
  assert.equal(readIndexedSource(root,source),content);
  // Hard links may point outside the workspace despite an apparently contained canonical path.
  linkSync(file,join(outside,"linked.ts"));
  assert.throws(()=>readIndexedSource(root,source));
  writeFileSync(join(outside,"b.ts"),"export function outside(){}");
  linkSync(join(outside,"b.ts"),join(root,"b.ts"));
  writeFileSync(join(outside,"config.json"),'{"type":"module"}');
  linkSync(join(outside,"config.json"),join(root,"package.json"));
  const d=discover(root);
  assert.equal(d.files.length,0);assert.equal(d.configs.size,0);assert.equal(d.partial,true);
  assert.equal(d.diagnostics.filter(x=>x.code==="FILE_SKIPPED").length,3);
});

test("canonical root in OS temporary directory keeps discovery and source identity consistent",t=>{
  const root=realpathSync(temp(t));
  writeFileSync(join(root,"file.ts"),"export function sample(){}");
  const d=discover(root);
  assert.equal(d.partial,false,JSON.stringify(d.diagnostics));
  assert.equal(d.files.length,1);
  assert.equal(readIndexedSource(root,d.files[0]!.source),"export function sample(){}");
});

test("Python overload declarations identify unique concrete implementation across imports and recursion",t=>{
  const p=temp(t);
  writeFileSync(join(p,"lib.py"),[
    "import typing as t",
    "@t.overload",
    "def wrap(v: int) -> int: ...",
    "@t.overload",
    "def wrap(v: str) -> str: ...",
    "def wrap(v):",
    "    def inner():",
    "        return wrap(v)",
    "    return inner"
  ].join("\n"));
  writeFileSync(join(p,"caller.py"),"from lib import wrap\ndef run(): return wrap(1)\n");
  const g=indexWorkspace(p),defs=g.symbols.filter(s=>s.name==="wrap");
  assert.equal(g.snapshot.status,"complete",JSON.stringify(g.diagnostics));
  assert.equal(defs.length,3);
  assert.equal(defs.filter(s=>s.attributes.declarationOnly===true).length,2);
  const impl=defs.find(s=>s.attributes.overloadImplementation===true)!;
  assert.equal(impl.span.start.line,6);
  assert.equal(g.edges.filter(e=>e.toId===impl.id&&e.kind==="calls"&&e.resolution==="inferred"&&e.evidence[0]?.ruleId==="A-20").length,2);
  assert.ok(defs.filter(s=>s.attributes.declarationOnly===true).every(s=>!g.controls.some(c=>c.ownerSymbolId===s.id)));
});
test("Python overload selection refuses shadowed imports, intervening statements and writes",t=>{
  const p=temp(t);
  writeFileSync(join(p,"shadow.py"),[
    "from typing import overload",
    "overload=other",
    "@overload",
    "def f(v): ...",
    "def f(v): return v",
    "def run(): return f(1)"
  ].join("\n"));
  writeFileSync(join(p,"gap.py"),[
    "from typing import overload as ov",
    "@ov",
    "def f(v): ...",
    "x=1",
    "def f(v): return v",
    "def run(): return f(1)"
  ].join("\n"));
  writeFileSync(join(p,"write.py"),[
    "from typing import overload",
    "@overload",
    "def f(v): ...",
    "def f(v): return v",
    "f=other",
    "def run(): return f(1)"
  ].join("\n"));
  const g=indexWorkspace(p);
  assert.equal(g.snapshot.status,"complete");
  assert.equal(g.symbols.filter(s=>s.attributes.overloadImplementation===true).length,0);
  assert.ok(g.edges.filter(e=>e.kind==="calls"&&g.symbols.some(s=>s.id===e.fromId&&s.name==="run")).every(e=>e.resolution==="unresolved"));
});

test("Python overload selection refuses mutated or escaped typing module aliases",t=>{
  const p=temp(t);
  for(const [file,write] of [["mutated.py","t.overload=other"],["escaped.py","alias=t"],["dynamic.py","exec('pass')"]]){
    writeFileSync(join(p,file!),[
      "import typing as t",write!,
      "@t.overload",
      "def f(v): ...",
      "def f(v): return v",
      "def run(): return f(1)"
    ].join("\n"));
  }
  const g=indexWorkspace(p);
  assert.equal(g.snapshot.status,"complete");
  assert.equal(g.symbols.filter(s=>s.attributes.overloadImplementation===true).length,0);
  assert.equal(g.edges.filter(e=>e.kind==="calls"&&g.symbols.some(s=>s.id===e.fromId&&s.name==="run")&&e.resolution==="unresolved").length,3);
});
test("Python overload selection does not assume an indexed typing module is stdlib",t=>{
  const p=temp(t);
  writeFileSync(join(p,"typing.py"),"def overload(fn): return fn");
  writeFileSync(join(p,"consumer.py"),[
    "from typing import overload as ov",
    "@ov",
    "def f(v): ...",
    "def f(v): return v",
    "def run(): return f(1)"
  ].join("\n"));
  const g=indexWorkspace(p);
  assert.equal(g.symbols.filter(s=>s.attributes.overloadImplementation===true).length,0);
  assert.ok(g.edges.some(e=>e.kind==="calls"&&g.symbols.some(s=>s.id===e.fromId&&s.name==="run")&&e.resolution==="unresolved"));
});

test("worker boundary rejects invalid facts, identities and dangling evidence in one pass",t=>{
  const root=temp(t);
  writeFileSync(join(root,"a.ts"),"export function a(){return 1}");
  const d=discover(root),facts=runStaticWorker(d.files,d.configs);
  assert.deepEqual(verified(facts,d.files),facts);
  const wrong=structuredClone(facts);
  wrong.sources[0]!.contentHash="a".repeat(64);
  assert.throws(()=>verified(wrong,d.files),e=>e instanceof WorkerFailure&&e.code==="WORKER_SOURCE_MISMATCH");
  const dangling=structuredClone(facts);
  dangling.edges[0]!.toId="missing";
  assert.throws(()=>verified(dangling,d.files));
  const stale=structuredClone(facts);
  stale.edges[0]!.evidence[0]!.sourceHash="a".repeat(64);
  assert.throws(()=>verified(stale,d.files));
  assert.throws(()=>verified({...facts,unexpected:true},d.files));
});
test("discovery decoder resets after invalid UTF-8 and hashes every file anew",t=>{
  const root=temp(t);
  writeFileSync(join(root,"a.ts"),Buffer.from([0xff]));
  writeFileSync(join(root,"b.ts"),"export const caf?=1");
  writeFileSync(join(root,"c.ts"),Buffer.from([0xef,0xbb,0xbf,0x61]));
  const first=discover(root);
  assert.equal(first.files[0]!.text,undefined);
  assert.equal(first.files[1]!.text,"export const caf?=1");
  assert.equal(first.files[2]!.text,"a");
  writeFileSync(join(root,"b.ts"),"export const caf?=2");
  const second=discover(root);
  assert.notEqual(second.files[1]!.source.contentHash,first.files[1]!.source.contentHash);
  assert.equal(second.files[1]!.source.size,first.files[1]!.source.size);
});
