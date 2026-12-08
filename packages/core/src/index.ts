import { Graph,type Diagnostic } from "@codeflow/contracts";
import type { Facts } from "@codeflow/analyzer-ts";
import { runStaticWorker,runPythonWorker,WorkerFailure } from "./worker-runner.js";
import { discover,sha,type Limits,type InputFile } from "./discovery.js";
export { discover } from "./discovery.js";
export { findPython } from "./python-runtime.js";

function empty():Facts {return {sources:[],symbols:[],boundaries:[],controls:[],edges:[],diagnostics:[]};}
function analyze(files:InputFile[],runner:()=>Facts,language:string):Facts {
  if(!files.length)return empty();
  try{
    const facts=runner();
    const actual=new Map(facts.sources.map(f=>[f.fileId,f]));
    if(actual.size!==files.length||facts.sources.length!==files.length||files.some(f=>{
      const a=actual.get(f.source.fileId);return !a||a.contentHash!==f.source.contentHash||a.relativePath!==f.source.relativePath||a.language!==f.source.language||a.size!==f.source.size;
    }))throw new WorkerFailure("WORKER_SOURCE_MISMATCH");
    // Validate cross references within each language before merging facts.
    const coverage={eligible:facts.sources.length,parsed:0,partial:0,failed:0,skipped:0};
    for(const s of facts.sources)coverage[s.parseStatus]++;
    Graph.parse({...facts,snapshot:{id:"validation",schemaVersion:1,analyzerVersion:"validation",
      configHash:"a".repeat(64),manifestHash:"a".repeat(64),dirty:true,createdAt:"2026-12-08T00:00:00Z",
      status:coverage.failed||coverage.partial||coverage.skipped?"partial":"complete",coverage}});
    return facts;
  }catch(error){
    return {...empty(),sources:files.map(f=>({...f.source,parseStatus:"failed"})),
      diagnostics:[{severity:"error",code:error instanceof WorkerFailure?error.code:"ANALYZER_FAILED",
        message:language+" analyzer failed; no unverified facts retained",recoverable:true}]};
  }
}
export function indexWorkspace(path:string,limits:Partial<Limits>={}):Graph {
  const d=discover(path,limits);
  const js=d.files.filter(f=>f.source.language!=="python"),py=d.files.filter(f=>f.source.language==="python");
  const facts=analyze(js,()=>runStaticWorker(js,d.configs),"TypeScript");
  const python=analyze(py,()=>runPythonWorker(py),"Python");
  const diagnostics:Diagnostic[]=[...d.diagnostics,...facts.diagnostics,...python.diagnostics];
  const sources=[...facts.sources,...python.sources].sort((a,b)=>a.relativePath<b.relativePath?-1:a.relativePath>b.relativePath?1:0);
  const coverage={eligible:sources.length,parsed:0,partial:0,failed:0,skipped:0};
  for(const s of sources)coverage[s.parseStatus]++;
  const configHash=sha(JSON.stringify({files:[...d.configs].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([p,c])=>[p,sha(c)]),limits:Object.entries(limits).sort(([a],[b])=>a<b?-1:a>b?1:0)}));
  const manifestHash=sha(JSON.stringify(sources.map(s=>[s.relativePath,s.contentHash])));
  const partial=d.partial||coverage.failed>0||coverage.partial>0||coverage.skipped>0||facts.diagnostics.length>0||python.diagnostics.length>0;
  const sortId=<T extends {id:string}>(items:T[])=>items.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return Graph.parse({snapshot:{id:"snapshot:"+sha([d.rootKey,configHash,manifestHash,"index-0.4",partial?"partial":"complete",sha(JSON.stringify(diagnostics))].join("\0")),
      schemaVersion:1,analyzerVersion:"index-0.4",configHash,manifestHash,dirty:true,
      createdAt:new Date().toISOString(),status:partial?"partial":"complete",coverage},
    sources,symbols:sortId([...facts.symbols,...python.symbols]),boundaries:sortId([...facts.boundaries,...python.boundaries]),
    controls:sortId([...facts.controls,...python.controls]),edges:sortId([...facts.edges,...python.edges]),diagnostics});
}
