// Read-only audit of a fixed source checkout. Never installs or executes target code.
import {spawnSync} from "node:child_process";
import {realpathSync} from "node:fs";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
import {indexWorkspace,readIndexedSource} from "../packages/core/dist/index.js";
import {GraphQuery} from "../packages/query/dist/index.js";
const [target,expected,search]=process.argv.slice(2);
if(!target||!/^[a-f0-9]{40}$/.test(expected??"")||!search)throw new Error("Usage: repository-audit.mjs PATH COMMIT SYMBOL");
const root=realpathSync(target);
function git(...args){
  const r=spawnSync("git",["-C",root,...args],{encoding:"utf8",timeout:10000,shell:false});
  if(r.status!==0)throw new Error("Git verification failed");
  return r.stdout.trim();
}
assert.equal(git("rev-parse","HEAD"),expected);
assert.equal(git("status","--porcelain","--untracked-files=all"),"","Expected clean pinned checkout");
const start=performance.now(),phases=[];
const graph=indexWorkspace(root,{},e=>phases.push({...e,atMs:Math.round(performance.now()-start)}));
const elapsedMs=Math.round(performance.now()-start);
const query=new GraphQuery(graph),found=query.search(search,{limit:20});
const match=found.items.find(x=>x.symbol.name===search);
assert.ok(match,"Expected symbol absent");
const flow=query.neighbors([match.symbol.id],{depth:2});
const byFile=new Map(graph.sources.map(s=>[s.fileId,s]));
const symbols=new Map(graph.symbols.map(s=>[s.id,s]));
const counts={};const calls=graph.edges.filter(e=>e.kind==="calls"||e.kind==="awaits"||e.kind==="constructs");
for(const edge of calls)counts[edge.resolution]=(counts[edge.resolution]??0)+1;
const diagnostics={};for(const d of graph.diagnostics)diagnostics[d.code]=(diagnostics[d.code]??0)+1;
// Verify a deterministic sample of evidence against the actual indexed bytes.
const sample=graph.edges.filter(e=>e.evidence.length).slice(0,100),texts=new Map();
let evidence=0;
for(const edge of sample)for(const ev of edge.evidence){
  const source=byFile.get(ev.fileId);assert.ok(source);
  if(!texts.has(source.fileId))texts.set(source.fileId,readIndexedSource(root,source).split(/\r?\n/));
  const lines=texts.get(source.fileId);
  assert.equal(ev.sourceHash,source.contentHash);
  assert.ok(ev.span.start.line>=1&&ev.span.end.line<=lines.length,"Evidence outside source");
  evidence++;
}
const examples=calls.filter(e=>e.resolution==="resolved"&&symbols.has(e.toId)).slice(0,15).map(e=>({
  caller:symbols.get(e.fromId)?.qualifiedName,callee:symbols.get(e.toId)?.qualifiedName,
  path:byFile.get(e.evidence[0].fileId)?.relativePath,line:e.evidence[0].span.start.line}));
assert.equal(git("rev-parse","HEAD"),expected);assert.equal(git("status","--porcelain","--untracked-files=all"),"");
console.log(JSON.stringify({commit:expected,status:graph.snapshot.status,coverage:graph.snapshot.coverage,elapsedMs,
  symbols:graph.symbols.length,edges:graph.edges.length,controls:graph.controls.length,calls:counts,diagnostics,
  search:{symbol:search,path:match.source.relativePath,nodes:flow.nodes.length,edges:flow.edges.length,truncated:flow.truncated},
  evidenceVerified:evidence,phases,examples,checkoutUnchanged:true}));
