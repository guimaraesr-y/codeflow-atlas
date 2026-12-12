// Independent source annotations, restricted to pinned clean checkouts.
import assert from "node:assert/strict";
import {readFileSync,realpathSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {indexWorkspace,readIndexedSource} from "../packages/core/dist/index.js";
const corpus=JSON.parse(readFileSync(new URL("./semantic-sites.json",import.meta.url),"utf8"));
const [name,path]=process.argv.slice(2);
assert.ok(Object.hasOwn(corpus,name)&&path,"Usage: semantic-oracle.mjs CORPUS PATH");
const {commit,sites,allowedPartial}=corpus[name],root=realpathSync(path);
function git(...args){
  const result=spawnSync("git",["-C",root,...args],{encoding:"utf8",timeout:10000,shell:false});
  assert.equal(result.status,0);return result.stdout.trim();
}
function clean(){assert.equal(git("rev-parse","HEAD"),commit);assert.equal(git("status","--porcelain","--untracked-files=all"),"");}
clean();
const graph=indexWorkspace(root);
// A specifically annotated partial corpus is an audit, not a complete-index
// acceptance gate. The exception is pinned to exact diagnostics and only
// sites within the explicitly allowed source scope.
if(allowedPartial){
  assert.equal(graph.snapshot.status,"partial");
  assert.ok(graph.sources.every(s=>s.parseStatus==="parsed"));
  assert.deepEqual(graph.diagnostics.filter(d=>d.severity!=="info").map(({code,message})=>({code,message})),allowedPartial.diagnostics);
  assert.ok(sites.every(s=>s[0].startsWith(allowedPartial.sitePrefix)&&(!s[3]||s[3].startsWith(allowedPartial.sitePrefix))));
}else assert.equal(graph.snapshot.status,"complete");
const sources=new Map(graph.sources.map(s=>[s.relativePath,s])),byId=new Map(graph.sources.map(s=>[s.fileId,s.relativePath]));
const symbols=new Map(graph.symbols.map(s=>[s.id,s]));
const texts=new Map(),edges=new Map();
for(const e of graph.edges){
  if(e.kind!=="calls"&&e.kind!=="constructs")continue;
  for(const ev of e.evidence){
    const key=JSON.stringify([ev.fileId,ev.span.start.line,ev.span.start.column,e.kind]);
    const list=edges.get(key)??[];list.push(e);edges.set(key,list);
  }
}
let correct=0,wrong=0,missing=0,externalCorrect=0,externalWrong=0,externalMissing=0,dynamicCorrect=0,dynamicWrong=0,dynamicMissing=0;
const results=[];
for(const [file,line,needle,targetFile,targetLine,kind,expected,exactEnd] of sites){
  const source=sources.get(file);assert.ok(source,file);
  if(!texts.has(file))texts.set(file,readIndexedSource(root,source).split(/\r?\n/));
  const text=texts.get(file)[line-1],column=text.indexOf(needle)+1;
  assert.ok(column>0&&text.indexOf(needle,column)===-1,"Ambiguous annotation "+file+":"+line);
  const candidates=(edges.get(JSON.stringify([source.fileId,line,column,kind]))??[]).filter(e=>!exactEnd||
    e.evidence.some(ev=>ev.fileId===source.fileId&&ev.span.start.line===line&&ev.span.start.column===column&&ev.span.end.line===line&&ev.span.end.column===column+needle.length));
  const predictions=candidates.map(e=>{
    const symbol=symbols.get(e.toId);
    return {resolution:e.resolution,path:symbol?byId.get(symbol.fileId):null,line:symbol?.span.start.line??null,name:symbol?.name??null};
  });
  const known=predictions.filter(e=>e.path&&["resolved","inferred","ambiguous"].includes(e.resolution));
  let status;
  if(expected==="dynamic"){
    // A runtime-selected callee must not be promoted to a unique known
    // implementation. Current oracle requires an explicit unresolved edge.
    if(known.length||predictions.some(p=>p.resolution==="external")){dynamicWrong++;status="dynamic-overclaimed";}
    else if(predictions.some(p=>p.resolution==="unresolved")){dynamicCorrect++;status="dynamic-unresolved";}
    else{dynamicMissing++;status="dynamic-missing";}
  }else if(expected==="external"){
    if(known.length){externalWrong++;status="wrong-internal";}
    else if(predictions.some(p=>p.resolution==="external")){externalCorrect++;status="external";}
    else{externalMissing++;status="external-missing";}
  }else if(known.length===1&&known[0].path===targetFile&&known[0].line===targetLine&&known[0].resolution!=="ambiguous"){
    correct++;status="correct";
  }else if(known.length){wrong++;status="wrong-or-ambiguous";}
  else{missing++;status="missing";}
  results.push({file,line,column,expected:targetFile?targetFile+":"+targetLine:expected,status,predictions});
}
clean();
console.log(JSON.stringify({corpus:name,commit,annotatedSites:sites.length,snapshotStatus:graph.snapshot.status,diagnostics:graph.diagnostics,internal:{correct,wrong,missing,
  precision:correct+wrong?correct/(correct+wrong):null,recall:correct/(correct+wrong+missing)},
  external:{correct:externalCorrect,wrong:externalWrong,missing:externalMissing},dynamic:{correct:dynamicCorrect,wrong:dynamicWrong,missing:dynamicMissing},results,checkoutUnchanged:true}));
if(wrong||externalWrong||dynamicWrong||dynamicMissing)process.exitCode=4; // misses are reported, not concealed or treated as proof of accuracy
