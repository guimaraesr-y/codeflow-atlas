import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { AnalyzerInput,Facts } from "@codeflow/analyzer-ts";
import { Graph,assertValidatedGraphRelations } from "@codeflow/contracts";
import { findPython,minimalEnv } from "./python-runtime.js";

export interface WorkerBudget { timeoutMs:number; maxInputBytes:number; maxOutputBytes:number; heapMiB:number }
const defaults:WorkerBudget={timeoutMs:120000,maxInputBytes:128*1024*1024,maxOutputBytes:128*1024*1024,heapMiB:1536};
export class WorkerFailure extends Error {
  constructor(readonly code:string){super(code);}
}
function validationGraph(facts:Facts,files:AnalyzerInput[]):Graph{
  const actual=new Map(facts.sources.map(f=>[f.fileId,f]));
  if(actual.size!==files.length||facts.sources.length!==files.length||files.some(f=>{
    const a=actual.get(f.source.fileId);
    return !a||a.contentHash!==f.source.contentHash||a.relativePath!==f.source.relativePath||a.language!==f.source.language||a.size!==f.source.size||a.encoding!==f.source.encoding;
  }))throw new WorkerFailure("WORKER_SOURCE_MISMATCH");
  const coverage={eligible:facts.sources.length,parsed:0,partial:0,failed:0,skipped:0};
  for(const s of facts.sources)coverage[s.parseStatus]++;
  return {...facts,snapshot:{id:"validation",schemaVersion:1,analyzerVersion:"validation",
    configHash:"a".repeat(64),manifestHash:"a".repeat(64),dirty:true,createdAt:"2026-12-08T00:00:00Z",
    status:coverage.failed||coverage.partial||coverage.skipped?"partial":"complete",coverage}};
}
export function verified(raw:unknown,files:AnalyzerInput[]):Facts{
  const {sources,symbols,boundaries,controls,edges,diagnostics}=Graph.parse(validationGraph(raw as Facts,files));
  return {sources,symbols,boundaries,controls,edges,diagnostics};
}
// Merged facts consist exclusively of records parsed by verified above.
// Recheck source identity and relations without cloning every record again.
export function verifyMergedFacts(facts:Facts,files:AnalyzerInput[]):Facts{
  assertValidatedGraphRelations(validationGraph(facts,files));
  return facts;
}
function runWorker(files:AnalyzerInput[],configs:Map<string,string>,overrides:Partial<WorkerBudget>,language:"ts"|"python",reuseFiles?:string[],reuseConnected=false):{facts:Facts;reusedFiles:string[];closedWorld:boolean} {
  const b={...defaults,...overrides};
  for(const n of Object.values(b))if(!Number.isSafeInteger(n)||n<1)throw new WorkerFailure("WORKER_BUDGET_INVALID");
  let estimate=0;
  for(const f of files)estimate+=f.source.size+1024;
  for(const [p,c] of configs)estimate+=Buffer.byteLength(p)+Buffer.byteLength(c);
  if(estimate>b.maxInputBytes)throw new WorkerFailure("WORKER_INPUT_LIMIT");
  const input=JSON.stringify({protocolVersion:1,files,configs:[...configs],...(reuseFiles?{reuseFiles,reuseConnected}:{})});
  if(Buffer.byteLength(input)>b.maxInputBytes)throw new WorkerFailure("WORKER_INPUT_LIMIT");
  let executable=process.execPath;
  let args=["--max-old-space-size="+b.heapMiB,fileURLToPath(new URL("./ts-worker.js",import.meta.url))];
  if(language==="python"){
    const python=findPython();
    if(!python)throw new WorkerFailure("PYTHON_UNAVAILABLE");
    executable=python.path;
    args=["-I","-S","-B",fileURLToPath(new URL("../../../workers/python/analyzer.py",import.meta.url))];
  }
  const child=spawnSync(executable,args,{
    cwd:tmpdir(),env:minimalEnv(),input,encoding:"utf8",timeout:b.timeoutMs,maxBuffer:b.maxOutputBytes,shell:false,windowsHide:true,killSignal:"SIGKILL",
  });
  if(child.error)throw new WorkerFailure((child.error as NodeJS.ErrnoException).code==="ETIMEDOUT"?"WORKER_TIMEOUT":(child.error as NodeJS.ErrnoException).code==="ENOBUFS"?"WORKER_OUTPUT_LIMIT":"WORKER_START_FAILED");
  if(child.status!==0)throw new WorkerFailure("WORKER_FAILED");
  try {
    const result=JSON.parse(child.stdout) as {protocolVersion:unknown;facts:Record<string,unknown>;reusedFiles?:unknown;closedWorld?:unknown};
    if(result.protocolVersion!==1||(result.closedWorld!==undefined&&typeof result.closedWorld!=="boolean"))throw new Error("Invalid protocol");
    const f=result.facts;
    const reused=result.reusedFiles??[];
    const allowed=new Set(reuseFiles??[]);
    if(!Array.isArray(reused)||reused.length>allowed.size||new Set(reused).size!==reused.length||
      reused.some(id=>typeof id!=="string"||!allowed.has(id))||
      (language==="ts"&&reused.length>0&&result.closedWorld!==true))throw new Error("Invalid reused files");
    const omitted=new Set(reused as string[]);
    // One strict graph parse checks the entire worker envelope, including
    // shape, source identity, referential integrity and evidence. Callers
    // receive validated facts; only cache reads and merged facts revalidate.
    const facts=verified(f,files.filter(file=>!omitted.has(file.source.fileId)));
    return {facts,reusedFiles:reused as string[],closedWorld:language==="ts"&&result.closedWorld===true};
  }catch(error){if(error instanceof WorkerFailure)throw error;throw new WorkerFailure("WORKER_PROTOCOL");}
}
export function runStaticWorker(files:AnalyzerInput[],configs:Map<string,string>,overrides:Partial<WorkerBudget>={}):Facts {
  return runWorker(files,configs,overrides,"ts").facts;
}
export function runPythonWorker(files:AnalyzerInput[],overrides:Partial<WorkerBudget>={}):Facts {
  return runWorker(files,new Map(),overrides,"python").facts;
}

export function runSelectivePythonWorker(files:AnalyzerInput[],reuseFiles:string[],reuseConnected=false){
  return runWorker(files,new Map(),{},"python",reuseFiles,reuseConnected);
}

export function runSelectiveStaticWorker(files:AnalyzerInput[],configs:Map<string,string>,reuseFiles:string[]){
  return runWorker(files,configs,{},"ts",reuseFiles);
}
