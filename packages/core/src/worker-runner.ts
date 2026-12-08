import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { AnalyzerInput, Facts } from "@codeflow/analyzer-ts";
import { Source, SymbolNode, Boundary, Edge, Diagnostic } from "@codeflow/contracts";

export interface WorkerBudget { timeoutMs:number; maxInputBytes:number; maxOutputBytes:number; heapMiB:number }
const defaults:WorkerBudget={timeoutMs:120000,maxInputBytes:128*1024*1024,maxOutputBytes:128*1024*1024,heapMiB:1536};
export class WorkerFailure extends Error {
  constructor(readonly code:string){super(code);}
}
export function runStaticWorker(files:AnalyzerInput[],configs:Map<string,string>,overrides:Partial<WorkerBudget>={}):Facts {
  const b={...defaults,...overrides};
  for(const n of Object.values(b))if(!Number.isSafeInteger(n)||n<1)throw new WorkerFailure("WORKER_BUDGET_INVALID");
  // Reject oversized inputs before JSON serialization; UTF-8 JSON expansion is also checked below.
  let estimate=0;
  for(const f of files) estimate+=f.source.size+1024;
  for(const [p,c] of configs)estimate+=Buffer.byteLength(p)+Buffer.byteLength(c);
  if(estimate>b.maxInputBytes)throw new WorkerFailure("WORKER_INPUT_LIMIT");
  const input=JSON.stringify({protocolVersion:1,files,configs:[...configs]});
  if(Buffer.byteLength(input)>b.maxInputBytes)throw new WorkerFailure("WORKER_INPUT_LIMIT");
  // Never inherit NODE_OPTIONS, loaders, PATH, or target cwd. Use our own trusted executable and script.
  const env:NodeJS.ProcessEnv={};
  if(process.platform==="win32"&&process.env.SystemRoot)env.SystemRoot=process.env.SystemRoot;
  const child=spawnSync(process.execPath,["--max-old-space-size="+b.heapMiB,fileURLToPath(new URL("./ts-worker.js",import.meta.url))],{
    cwd:tmpdir(),env,input,encoding:"utf8",timeout:b.timeoutMs,maxBuffer:b.maxOutputBytes,shell:false,windowsHide:true,killSignal:"SIGKILL",
  });
  if(child.error)throw new WorkerFailure((child.error as NodeJS.ErrnoException).code==="ETIMEDOUT"?"WORKER_TIMEOUT":(child.error as NodeJS.ErrnoException).code==="ENOBUFS"?"WORKER_OUTPUT_LIMIT":"WORKER_START_FAILED");
  if(child.status!==0)throw new WorkerFailure("WORKER_FAILED");
  try {
    const result=JSON.parse(child.stdout) as {protocolVersion:unknown;facts:Record<string,unknown>};
    if(result.protocolVersion!==1)throw new Error("Invalid protocol");
    const f=result.facts;
    return {sources:Source.array().parse(f.sources),symbols:SymbolNode.array().parse(f.symbols),boundaries:Boundary.array().parse(f.boundaries),
      edges:Edge.array().parse(f.edges),diagnostics:Diagnostic.array().parse(f.diagnostics)};
  }catch{throw new WorkerFailure("WORKER_PROTOCOL");}
}
