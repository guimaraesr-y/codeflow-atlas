import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { analyzeTypeScript, type AnalyzerInput } from "./index.js";
function src(p:string,text:string,lang:"typescript"|"javascript"="typescript"):AnalyzerInput {
  return {text,source:{fileId:"f:"+p,relativePath:p,language:lang,contentHash:createHash("sha256").update(text).digest("hex"),encoding:"utf-8",size:Buffer.byteLength(text),parseStatus:"skipped"}};
}
test("lexical binding, alias, reexport, shadowing, recursion and multiple sites",()=>{
  const g=analyzeTypeScript([
    src("a.ts","export function save(){ save(); }"),
    src("barrel.ts","export { save as store } from './a.js';"),
    src("b.ts","import {store} from './barrel.js'; function run(){ const alias=store; alias(); store(); store(); } function shadow(){ function store(){} store(); }")
  ]);
  const save=g.symbols.find(s=>s.name==="save"),run=g.symbols.find(s=>s.name==="run"),shadow=g.symbols.find(s=>s.name==="shadow"),inner=g.symbols.find(s=>s.name==="store");
  assert.ok(save&&run&&shadow&&inner);
  const calls=g.edges.filter(e=>e.kind==="calls");
  assert.equal(calls.filter(e=>e.fromId===run.id&&e.toId===save.id&&e.resolution==="resolved").length,3);
  assert.ok(calls.some(e=>e.fromId===save.id&&e.toId===save.id));
  assert.ok(calls.some(e=>e.fromId===shadow.id&&e.toId===inner.id));
});
test("method dispatch is inferred, unknown calls and external boundaries explicit",()=>{
  const g=analyzeTypeScript([src("a.ts","import {x} from 'external-package'; class A { method(){} } async function run(f:()=>void){ const a=new A(); await a.method(); f(); x(); }")]);
  const method=g.symbols.find(s=>s.name==="method");assert.ok(method);
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.toId===method.id&&e.resolution==="inferred"));
  assert.ok(g.edges.some(e=>e.kind==="awaits"&&e.toId===method.id));
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.resolution==="unresolved"));
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.resolution==="external"));
});
test("mutable direct callable not marked resolved; imports cannot escape virtual tree",()=>{
  const g=analyzeTypeScript([src("a.ts","import { outside } from '../../secret.js'; function a(){} a=()=>{}; a(); outside();")]);
  assert.equal(g.edges.filter(e=>e.kind==="calls"&&e.resolution==="resolved").length,0);
  assert.ok(g.edges.some(e=>e.kind==="imports"&&e.resolution==="unresolved"));
});
test("syntax diagnostics and declaration-only file",()=>{
  const g=analyzeTypeScript([src("bad.ts","export function broken( {"),src("lib.d.ts","export declare function foo(): void;")]);
  assert.ok(g.diagnostics.some(d=>d.code==="SYNTAX_PARTIAL"));
  assert.equal(g.sources.find(s=>s.relativePath==="bad.ts")?.parseStatus,"partial");
  assert.ok(g.symbols.some(s=>s.name==="foo"&&s.attributes.declarationOnly===true));
});
test("JavaScript arrow and CommonJS literal import",()=>{
  const g=analyzeTypeScript([src("a.js","const fn=()=>{}; fn(); require('./b.js');","javascript"),src("b.js","module.exports = 1;","javascript")]);
  const fn=g.symbols.find(s=>s.name==="fn");assert.ok(fn);
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.toId===fn.id&&e.resolution==="resolved"));
  assert.ok(g.edges.some(e=>e.kind==="imports"&&e.resolution==="resolved"));
});

test("type-only imports and local paths do not become runtime imports",()=>{
  const g=analyzeTypeScript([src("a.ts","export interface T {}; export function run(){}"),src("b.ts","import { type T } from '@app/a'; import { run, type T as U } from '@app/a'; run();")],new Map([["tsconfig.json",JSON.stringify({compilerOptions:{baseUrl:".",paths:{"@app/*":["*"]}}})]]));
  const run=g.symbols.find(s=>s.name==="run"); assert.ok(run);
  assert.equal(g.edges.filter(e=>e.kind==="type_imports"&&e.resolution==="resolved").length,2);
  assert.equal(g.edges.filter(e=>e.kind==="imports"&&e.resolution==="resolved").length,1);
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.toId===run.id&&e.resolution==="resolved"));
});
test("destructuring writes and direct eval never create certain runtime bindings",()=>{
  const a=analyzeTypeScript([src("a.ts","function f(){} [f]=[()=>{}]; f();")]);
  assert.equal(a.edges.filter(e=>e.kind==="calls"&&e.resolution==="resolved").length,0);
  const b=analyzeTypeScript([src("a.ts","function f(){} eval('f = () => {}'); f();")]);
  assert.equal(b.edges.filter(e=>e.kind==="calls"&&e.resolution==="resolved").length,0);
});

test("nested projects, inherited paths, references and distinct aliases",()=>{
  const g=analyzeTypeScript([
    src("apps/a/src/main.ts","import {save} from '@local/service'; export function startA(){ save(); }"),
    src("apps/a/src/service.ts","export function save(){}"),
    src("apps/b/src/main.ts","import {save} from '@local/service'; export function startB(){ save(); }"),
    src("apps/b/src/service.ts","export function save(){}"),
    src("apps/a/outside.ts","export function outside(){}"),
  ],new Map([
    ["tsconfig.json",JSON.stringify({files:[],references:[{path:"./apps/a/tsconfig.build.json"},{path:"./apps/b"}]})],
    ["apps/a/tsconfig.base.json",JSON.stringify({compilerOptions:{baseUrl:".",paths:{"@local/*":["src/*"]}}})],
    ["apps/a/tsconfig.build.json",JSON.stringify({extends:"./tsconfig.base.json",include:["src/**/*.ts"]})],
    ["apps/b/tsconfig.json",JSON.stringify({compilerOptions:{baseUrl:".",paths:{"@local/*":["src/*"]}},include:["src/**/*.ts"]})],
  ]));
  for(const app of ["a","b"]){
    const start=g.symbols.find(s=>s.name==="start"+app.toUpperCase());
    const save=g.symbols.find(s=>s.name==="save"&&s.fileId==="f:apps/"+app+"/src/service.ts");
    assert.ok(start&&save);
    assert.ok(g.edges.some(e=>e.kind==="calls"&&e.fromId===start.id&&e.toId===save.id&&e.resolution==="resolved"),app);
  }
  assert.ok(g.diagnostics.some(d=>d.code==="CONFIG_UNASSIGNED"));
  assert.equal(g.edges.filter(e=>e.kind==="calls").length,2);
});
test("declared workspace dependencies respect exports and condition mode",()=>{
  const g=analyzeTypeScript([
    src("apps/web/main.mts","import {publicFn} from '@acme/lib'; import {hidden} from '@acme/lib/private'; publicFn(); hidden();"),
    src("packages/lib/src/public.ts","export function publicFn(){}"),
    src("packages/lib/src/private.ts","export function hidden(){}"),
    src("packages/lib/src/cjs.cts","export function publicFn(){}"),
  ],new Map([
    ["apps/web/package.json",JSON.stringify({name:"web",type:"module",dependencies:{"@acme/lib":"workspace:*"}})],
    ["packages/lib/package.json",JSON.stringify({name:"@acme/lib",type:"module",exports:{".":{import:"./src/public.ts",require:"./src/cjs.cts"}}})],
  ]));
  const target=g.symbols.find(s=>s.name==="publicFn"&&s.fileId==="f:packages/lib/src/public.ts");assert.ok(target);
  assert.ok(g.edges.some(e=>e.kind==="calls"&&e.toId===target.id&&e.resolution==="resolved"));
  assert.ok(g.edges.some(e=>e.kind==="imports"&&e.resolution==="unresolved"));
  const hidden=g.symbols.find(s=>s.name==="hidden");assert.ok(hidden);
  assert.ok(!g.edges.some(e=>e.kind==="calls"&&e.toId===hidden.id));
});
test("heritage and callback references are distinct from calls",()=>{
  const g=analyzeTypeScript([src("a.ts","interface I { m():void }; class Base{}; class Child extends Base implements I { m(){} }; function cb(){}; function consume(f:()=>void){}; function run(){ consume(cb); }")]);
  const sym=(name:string)=>g.symbols.find(s=>s.name===name)?.id;
  assert.ok(g.edges.some(e=>e.kind==="extends"&&e.fromId===sym("Child")&&e.toId===sym("Base")));
  assert.ok(g.edges.some(e=>e.kind==="implements"&&e.fromId===sym("Child")&&e.toId===sym("I")));
  assert.ok(g.edges.some(e=>e.kind==="callback_candidate"&&e.toId===sym("cb")&&e.resolution==="inferred"));
  assert.ok(!g.edges.some(e=>e.kind==="calls"&&e.toId===sym("cb")));
});

test("union method dispatch preserves candidate group and never asserts runtime target",()=>{
  const g=analyzeTypeScript([src("a.ts","class A { m(){} } class B { m(){} } function run(x:A|B){ x.m(); }")]);
  const call=g.edges.filter(e=>e.kind==="calls");
  assert.equal(call.length,2);
  assert.ok(call.every(e=>e.resolution==="ambiguous"&&e.candidateGroupId===call[0]?.candidateGroupId));
  assert.equal(new Set(call.map(e=>e.toId)).size,2);
});
test("same-named npm dependency is not assumed to be a workspace package",()=>{
  const g=analyzeTypeScript([src("app/main.ts","import {f} from 'lib'; f();"),src("packages/lib/index.ts","export function f(){}")],
    new Map([["app/package.json",JSON.stringify({dependencies:{lib:"1.0.0"}})],["packages/lib/package.json",JSON.stringify({name:"lib",main:"index.ts"})]]));
  assert.ok(!g.edges.some(e=>e.kind==="calls"&&e.resolution==="resolved"));
});
test("type-only callable import cannot establish a runtime call",()=>{
  const g=analyzeTypeScript([src("a.ts","export function f(){}"),src("b.ts","import type {f} from './a.js'; f();")]);
  assert.ok(!g.edges.some(e=>e.kind==="calls"&&e.resolution==="resolved"));
});

test("oracle: 260 annotated call sites per language; resolved precision and recall",()=>{
  for(const language of ["typescript","javascript"] as const){
    const ext=language==="typescript"?"ts":"js";
    const inputs:AnalyzerInput[]=[];
    type Expect={fileId:string;line:number;target?:string;targetFile?:string};
    const expected:Expect[]=[];
    for(let i=0;i<20;i++){
      const prefix="case"+i+"/", lib=prefix+"lib."+ext, barrel=prefix+"barrel."+ext, file=prefix+"main."+ext;
      inputs.push(src(lib,"export function save(){}; export function other(){}",language));
      inputs.push(src(barrel,"export { save as store, other } from './lib.js';",language));
      const lines=[
        "import {store,other} from './barrel.js';",
        "import {external} from 'uninstalled-package';",
        "function inner(){ }",
        "function rec(){ rec(); }",
        "function run(unknown){",
        "  store();",
        "  other();",
        "  inner();",
        "  const alias=store;",
        "  alias();",
        "  store();",
        "  function local(){ }",
        "  local();",
        "  { function store(){ } store(); }",
        "  const arrow=()=>{};",
        "  arrow();",
        "  unknown();",
        "  external();",
        "  let mutable=inner; mutable=other; mutable();",
        "  const obj={m(){}}; obj.m();",
        "}",
      ];
      inputs.push(src(file,lines.join("\n"),language));
      const e=(line:number,target?:string,targetFile?:string)=>expected.push({fileId:"f:"+file,line,...(target?{target,targetFile:"f:"+(targetFile??file)}:{})});
      e(4,"rec");e(6,"save",lib);e(7,"other",lib);e(8,"inner");e(10,"save",lib);e(11,"save",lib);
      e(13,"local");e(14,"store");e(16,"arrow");e(17);e(18);e(19);e(20);
    }
    const g=analyzeTypeScript(inputs);
    const symbols=new Map(g.symbols.map(s=>[s.id,s]));
    const observed=new Map<string,EdgeLike[]>();
    type EdgeLike={toId:string};
    for(const edge of g.edges.filter(e=>e.kind==="calls"&&e.resolution==="resolved")){
      const ev=edge.evidence[0]!;const key=ev.fileId+":"+ev.span.start.line;
      const list=observed.get(key)??[];list.push(edge);observed.set(key,list);
    }
    let tp=0,fp=0,fn=0;
    for(const item of expected){
      const key=item.fileId+":"+item.line;const edges=observed.get(key)??[];
      const correct=edges.filter(e=>symbols.get(e.toId)?.name===item.target&&symbols.get(e.toId)?.fileId===item.targetFile).length;
      if(item.target&&correct===1)tp++;
      else if(item.target)fn++;
      fp+=edges.length-correct;
      observed.delete(key);
    }
    for(const list of observed.values())fp+=list.length;
    const precision=tp/(tp+fp),recall=tp/(tp+fn);
    console.log(language+" oracle: sites="+expected.length+" tp="+tp+" fp="+fp+" fn="+fn+" precision="+precision+" recall="+recall);
    assert.equal(expected.length,260);assert.ok(precision>=0.98);assert.ok(recall>=0.9);
    assert.equal(fp,0);
  }
});

test("Express: imported factory, router mount, middleware and handler binding",()=>{
  const g=analyzeTypeScript([src("app.ts",[
    "import express, {Router as makeRouter} from 'express';",
    "const app=express(); const router=makeRouter();",
    "function auth(){} function save(){} function handler(){save();}",
    "router.post('/orders', auth, handler); app.use('/api',router);",
    "app.get('/health', ()=>{});",
    "function shadow(app:any){ app.get('/fake', handler); }",
    "const bogus={get(){}}; bogus.get('/fake2',handler);",
    "router.get(dynamicPath,handler);",
  ].join("\n"))]);
  const entries=g.symbols.filter(s=>s.kind==="entry");
  assert.deepEqual(entries.map(s=>s.name).sort(),["GET /health","POST /api/orders"]);
  const order=entries.find(s=>s.name==="POST /api/orders")!;
  assert.equal(order.attributes.pathScope,"mounted-candidate");
  const ids=new Map(g.symbols.map(s=>[s.id,s.name]));
  assert.deepEqual(g.edges.filter(e=>e.fromId===order.id&&e.kind==="handles").map(e=>ids.get(e.toId)).sort(),["auth","handler"]);
  assert.ok(g.edges.filter(e=>e.kind==="handles").every(e=>e.resolution==="inferred"));
  assert.ok(g.edges.some(e=>e.fromId===g.symbols.find(s=>s.name==="handler")?.id&&e.kind==="calls"&&ids.get(e.toId)==="save"));
});
test("Nest HTTP decorators respect import aliases and lexical provenance",()=>{
  const g=analyzeTypeScript([src("controller.ts",[
    "import {Controller as C, Get as Read, Post} from '@nestjs/common';",
    "@C('orders') class Orders { @Read(':id') getOne(){} @Post() create(){} }",
    "function Controller(x:any){return x;} function Get(x:any){return x;}",
    "@Controller('fake') class Fake { @Get('fake') nope(){} }",
  ].join("\n"))]);
  assert.deepEqual(g.symbols.filter(s=>s.kind==="entry").map(s=>s.name).sort(),["GET /orders/:id","POST /orders"]);
  const e=g.symbols.find(s=>s.name==="GET /orders/:id")!;
  assert.equal(e.attributes.globalPrefixUnknown,true);
  assert.ok(g.edges.some(x=>x.fromId===e.id&&x.kind==="handles"&&x.toId===g.symbols.find(s=>s.name==="getOne")?.id));
});
test("Next conventions and React handlers require project dependency and explicit symbols",()=>{
  const files=[
    src("app/orders/route.ts","export function GET(){}; export const POST=()=>{}; function DELETE(){}"),
    src("app/[id]/route.ts","export function GET(){}"),
    src("app/widget.tsx","function Button(){return <div/>} function clicked(){} export function Page(){return <Button onClick={clicked}/>;}"),
  ];
  const config=new Map([["package.json",JSON.stringify({dependencies:{next:"15.0.0",react:"19.0.0"}})]]);
  const g=analyzeTypeScript(files,config),bare=analyzeTypeScript(files);
  assert.deepEqual(g.symbols.filter(s=>s.kind==="entry").map(s=>s.name).sort(),["GET /orders","POST /orders"]);
  assert.equal(bare.symbols.filter(s=>s.kind==="entry").length,0);
  const page=g.symbols.find(s=>s.name==="Page")!;
  const names=g.edges.filter(e=>e.fromId===page.id&&e.kind==="callback_candidate").map(e=>g.symbols.find(s=>s.id===e.toId)?.name);
  assert.deepEqual(names.sort(),["Button","clicked"]);
  assert.ok(!g.edges.some(e=>e.fromId===page.id&&e.kind==="calls"));
});
test("framework false positives: type imports, local path aliases and mutable receivers",()=>{
  const g=analyzeTypeScript([
    src("a.ts","import type express from 'express'; const app=express(); app.get('/fake',()=>{});"),
    src("b.ts","import express from 'express'; let app=express(); app.get('/fake',()=>{});"),
    src("c.ts","import express from 'express'; const app=express(); app.get('/fake',()=>{});"),
    src("fake.ts","export default function express(){return {get(){}};}"),
  ],new Map([["tsconfig.json",JSON.stringify({compilerOptions:{baseUrl:".",paths:{express:["fake.ts"]}}})]]));
  assert.equal(g.symbols.filter(s=>s.kind==="entry").length,0);
  const independent=analyzeTypeScript([
    src("a.ts","import type express from 'express'; const app=express(); app.get('/fake',()=>{});"),
    src("b.ts","import express from 'express'; let app=express(); app.get('/fake',()=>{});"),
  ]);
  assert.equal(independent.symbols.filter(s=>s.kind==="entry").length,0);
});

test("Next static page and Pages API default exports; special files excluded",()=>{
  const g=analyzeTypeScript([
    src("src/app/page.tsx","export default function Home(){return <div/>;}"),
    src("src/pages/api/orders/index.ts","export default function handler(){}"),
    src("src/pages/about.tsx","const About=()=>null; export default About;"),
    src("src/pages/_app.tsx","export default function App(){}"),
    src("src/pages/[slug].tsx","export default function Dynamic(){}"),
  ],new Map([["package.json",JSON.stringify({dependencies:{next:"15.0.0"}})]]));
  assert.deepEqual(g.symbols.filter(s=>s.kind==="entry").map(s=>s.name).sort(),["ANY /api/orders","PAGE /","PAGE /about"]);
});
test("Express unresolved handler and two distinct mounts retain evidence",()=>{
  const g=analyzeTypeScript([src("a.ts",[
    "import express from 'express';",
    "const app=express(); const router=express.Router();",
    "router.get('/x', unknownHandler); app.use('/a',router); app.use('/b',router);",
  ].join("\n"))]);
  const entries=g.symbols.filter(s=>s.kind==="entry");
  assert.deepEqual(entries.map(s=>s.name).sort(),["GET /a/x","GET /b/x"]);
  for(const e of entries){
    assert.ok(g.edges.some(x=>x.fromId===e.id&&x.kind==="handles"&&x.resolution==="unresolved"));
    assert.equal(g.edges.filter(x=>x.toId===e.id&&x.kind==="registers").length,2);
  }
});
