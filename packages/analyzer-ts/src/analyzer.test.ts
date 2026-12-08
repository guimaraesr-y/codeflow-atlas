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
