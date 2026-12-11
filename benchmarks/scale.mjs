import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,statSync} from "node:fs";
import {join} from "node:path";
import {tmpdir,platform,arch,cpus,totalmem} from "node:os";
import {performance} from "node:perf_hooks";
import {spawnSync} from "node:child_process";
import {indexWorkspace,indexWithCache} from "../packages/core/dist/index.js";
import {GraphQuery} from "../packages/query/dist/index.js";
import {GraphStore} from "../packages/graph-store/dist/index.js";

const size=Number(process.argv[2]??1000),runs=Number(process.argv[3]??1),largeCache=process.argv[4]==="--cache";
if(![100,1000,10000].includes(size)||!Number.isInteger(runs)||runs<1||runs>5||(process.argv.length>5||(process.argv.length===5&&!largeCache)))throw new Error("Usage: node benchmarks/scale.mjs [100|1000|10000] [1..5] [--cache]");
const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-scale-"))),workspace=join(root,"workspace"),cache=join(root,"cache");
const p=(xs,q)=>[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*q)-1]??null;
const summary=xs=>({medianMs:p(xs,.5),p95Ms:p(xs,.95),samples:xs.length});
const timed=fn=>{const t=performance.now(),value=fn();return {ms:Math.round((performance.now()-t)*100)/100,value};};
const peak=()=>Math.round(process.resourceUsage().maxRSS/1024*100)/100;
let store;
try{
  mkdirSync(workspace);mkdirSync(cache);
  for(const dir of ["ts","py"])mkdirSync(join(workspace,dir));
  const table=Array.from({length:94},(_,i)=>"  "+(i+1)+",").join("\n");
  const pad=n=>String(n).padStart(5,"0");
  let loc=0,bytes=0;
  for(let i=0;i<size/2;i++){
    const id=pad(i),prev=pad(i-1),linked=i%10!==0;
    const ts=(linked?"import { run_"+prev+" } from './m"+prev+".js';\n":"")+"const table = [\n"+table+"\n];\nexport function run_"+id+"(n: number): number {\n  return "+(linked?"run_"+prev+"(n)":"n")+" + table[0]!;\n}\n";
    const py=(linked?"from m"+prev+" import run_"+prev+"\n":"")+"table = [\n"+table+"\n]\ndef run_"+id+"(n):\n    return "+(linked?"run_"+prev+"(n)":"n")+" + table[0]\n";
    for(const [dir,ext,content] of [["ts","ts",ts],["py","py",py]]){
      const file=join(workspace,dir,"m"+id+"."+ext);writeFileSync(file,content);bytes+=statSync(file).size;loc+=content.split("\n").length-1;
    }
  }
  const py=spawnSync("python",["--version"],{encoding:"utf8",shell:false,timeout:5000});
  console.log(JSON.stringify({event:"environment",size,runs,loc,bytes,platform:platform(),arch:arch(),cpu:cpus()[0]?.model,logicalCpus:cpus().length,ramMiB:Math.round(totalmem()/1048576),node:process.version,python:py.stdout?.trim()||py.stderr?.trim()||"unknown",rssScope:"driver only; excludes child analyzers"}));
  const cold=[];
  let graph;
  for(let i=0;i<runs;i++){
    const events=[];const t=performance.now();
    const result=timed(()=>indexWorkspace(workspace,{},e=>events.push({...e,atMs:Math.round(performance.now()-t)})));
    graph=result.value;cold.push(result.ms);
    console.log(JSON.stringify({event:"cold",run:i+1,ms:result.ms,status:graph.snapshot.status,coverage:graph.snapshot.coverage,counts:{symbols:graph.symbols.length,edges:graph.edges.length,controls:graph.controls.length},diagnostics:graph.diagnostics.slice(0,10).map(d=>d.code),driverPeakMiB:peak(),phases:events}));
    if(graph.snapshot.status!=="complete")break;
  }
  console.log(JSON.stringify({event:"coldSummary",...summary(cold),complete:graph.snapshot.status==="complete",driverPeakMiB:peak()}));
  const built=timed(()=>new GraphQuery(graph)),q=built.value;
  const roots=graph.symbols.filter(s=>s.kind==="function"&&s.name.startsWith("run_"));
  const search=[],neighbors=[];
  for(let i=0;i<100&&roots.length;i++){
    const s=roots[Math.floor(i*roots.length/100)];
    const a=timed(()=>q.search(s.name,{limit:20}));if(!a.value.items.some(x=>x.symbol.id===s.id))throw new Error("Search oracle failed");
    search.push(a.ms);neighbors.push(timed(()=>q.neighbors([s.id],{depth:2})).ms);
  }
  console.log(JSON.stringify({event:"queries",constructionMs:built.ms,search:summary(search),neighbors:summary(neighbors),driverPeakMiB:peak()}));
  if((size<=1000||largeCache)&&graph.snapshot.status==="complete"){
    store=new GraphStore(workspace,cache);
    // Wrap only benchmark calls; production storage and invalidation stay unchanged.
    function cacheRun(label){
      const events=[],operations=[],start=performance.now();
      const measure=(name,fn)=>{const t=performance.now();try{return fn();}finally{operations.push({name,atMs:Math.round(t-start),ms:Math.round((performance.now()-t)*100)/100});}};
      const instrumented={rootKey:store.rootKey,
        readIndex:key=>measure("readIndex",()=>store.readIndex(key)),
        readPartition:(language,key)=>measure("readPartition:"+language,()=>store.readPartition(language,key)),
        readPartitionEntry:(language,key)=>measure("readPartitionEntry:"+language,()=>store.readPartitionEntry(language,key)),
        readPreviousPartition:language=>measure("readPreviousPartition:"+language,()=>store.readPreviousPartition(language)),
        publish:(graph,parts,fingerprint)=>{
          console.log(JSON.stringify({event:"partitionPublication",label,retained:parts.filter(p=>"retainedDigest" in p).map(p=>p.language),materialized:parts.filter(p=>"facts" in p).map(p=>p.language)}));
          return measure("publish",()=>store.publish(graph,parts,fingerprint));
        }};
      const run=timed(()=>indexWithCache(workspace,instrumented,{progress:event=>events.push({...event,atMs:Math.round(performance.now()-start)})}));
      console.log(JSON.stringify({event:"cacheProfile",label,ms:run.ms,stats:run.value.stats,phases:events,storage:operations}));
      return run;
    }
    const first=cacheRun("first"),warm=cacheRun("unchanged");
    if(first.value.graph.snapshot.id!==graph.snapshot.id||warm.value.graph.snapshot.id!==graph.snapshot.id)throw new Error("Cold/cache equivalence failed");
    writeFileSync(join(workspace,"ts","m00000.ts"),"export function run_00000(n:number):number{return n+2;}\n");
    const edit=cacheRun("one-ts-edit"),full=timed(()=>indexWorkspace(workspace));
    if(edit.value.graph.snapshot.id!==full.value.snapshot.id)throw new Error("Edited/full equivalence failed");
    console.log(JSON.stringify({event:"cache",firstMs:first.ms,warmMs:warm.ms,editMs:edit.ms,fullMs:full.ms,reused:warm.value.stats.reused,editReused:edit.value.stats.reused,equivalent:true,driverPeakMiB:peak()}));
  }
}finally{store?.close();rmSync(root,{recursive:true,force:true});}
