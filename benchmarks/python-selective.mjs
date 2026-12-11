// A controlled favorable workload and a connected cohort. No target execution.
import {mkdtempSync,mkdirSync,writeFileSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
import {indexWithCache,indexWorkspace} from "../packages/core/dist/index.js";
import {GraphStore} from "../packages/graph-store/dist/index.js";
const size=Number(process.argv[2]??1000);
assert.ok(Number.isInteger(size)&&size>=100&&size<=5000);
const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-selective-bench-"))),workspace=join(root,"repo"),cache=join(root,"cache");
let store;
const timed=fn=>{const t=performance.now(),value=fn();return {ms:Math.round((performance.now()-t)*100)/100,value};};
try{
  mkdirSync(workspace);mkdirSync(cache);mkdirSync(join(workspace,"pkg"));
  const body="table = ["+Array.from({length:94},(_,i)=>String(i)).join(",")+"]\ndef run(n):\n    return n + table[0]\n";
  const connected=Math.floor(size/10);
  for(let i=0;i<size-connected;i++)writeFileSync(join(workspace,"island_"+i+".py"),body);
  for(let i=0;i<connected;i++)writeFileSync(join(workspace,"pkg","m"+i+".py"),(i?"from .m"+(i-1)+" import run as previous\n":"")+body);
  store=new GraphStore(workspace,cache);
  const first=timed(()=>indexWithCache(workspace,store));
  assert.equal(first.value.graph.snapshot.status,"complete");
  writeFileSync(join(workspace,"island_0.py"),"def run(n): return n+2\n");
  const isolated=timed(()=>indexWithCache(workspace,store)),full=timed(()=>indexWorkspace(workspace));
  assert.equal(isolated.value.graph.snapshot.id,full.value.snapshot.id);
  assert.equal(isolated.value.stats.pythonFilesReused,size-connected-1);
  writeFileSync(join(workspace,"pkg","m0.py"),"def run(n): return n+3\n");
  const linked=timed(()=>indexWithCache(workspace,store)),linkedFull=timed(()=>indexWorkspace(workspace));
  assert.equal(linked.value.graph.snapshot.id,linkedFull.value.snapshot.id);
  assert.equal(linked.value.stats.pythonFilesReused,size-connected);
  console.log(JSON.stringify({size,connected,firstMs:first.ms,isolatedEdit:{ms:isolated.ms,fullMs:full.ms,reused:isolated.value.stats.pythonFilesReused},
    connectedEdit:{ms:linked.ms,fullMs:linkedFull.ms,reused:linked.value.stats.pythonFilesReused},equivalent:true}));
}finally{store?.close();rmSync(root,{recursive:true,force:true});}
