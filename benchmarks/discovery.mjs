import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
import {discover} from "../packages/core/dist/index.js";
const size=Number(process.argv[2]??10000),runs=Number(process.argv[3]??5);
assert.ok(Number.isInteger(size)&&size>=100&&size<=10000&&Number.isInteger(runs)&&runs>=1&&runs<=5);
const root=realpathSync(mkdtempSync(join(tmpdir(),"atlas-discovery-")));
try{
  const body="export function run(n:number){return n+1}\n"+"// line\n".repeat(94);
  for(let i=0;i<Math.ceil(size/100);i++)mkdirSync(join(root,"dir"+i));
  for(let i=0;i<size;i++)writeFileSync(join(root,"dir"+Math.floor(i/100),"m"+i+".ts"),body);
  const samples=[];let identity;
  for(let i=0;i<runs;i++){
    const start=performance.now(),result=discover(root),ms=performance.now()-start;
    assert.equal(result.partial,false);assert.equal(result.files.length,size);
    const next=JSON.stringify(result.files.map(f=>[f.source.relativePath,f.source.contentHash,f.source.size]));
    if(identity!==undefined)assert.equal(next,identity);identity=next;
    samples.push(Math.round(ms*100)/100);
  }
  const sorted=[...samples].sort((a,b)=>a-b);
  console.log(JSON.stringify({size,runs,samples,medianMs:sorted[Math.ceil(runs/2)-1],p95Ms:sorted[Math.ceil(runs*.95)-1],platform:process.platform,node:process.version}));
}finally{rmSync(root,{recursive:true,force:true});}
