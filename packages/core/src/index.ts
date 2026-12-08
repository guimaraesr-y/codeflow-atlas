import { Graph, type Diagnostic } from "@codeflow/contracts";
import { analyzeTypeScript, type Facts } from "@codeflow/analyzer-ts";
import { discover, sha, type Limits } from "./discovery.js";
export { discover } from "./discovery.js";

export function indexWorkspace(path:string,limits:Partial<Limits>={}):Graph {
  const d=discover(path,limits);
  let facts:Facts;
  try { facts=analyzeTypeScript(d.files,d.configs); }
  catch {
    facts={sources:d.files.filter(f=>f.source.language!=="python").map(f=>({...f.source,parseStatus:"failed"})),
      symbols:[],boundaries:[],edges:[],diagnostics:[{severity:"error",code:"ANALYZER_FAILED",message:"TypeScript analyzer failed; no unverified facts retained",recoverable:true}]};
  }
  const python=d.files.filter(f=>f.source.language==="python").map(f=>f.source);
  const diagnostics:Diagnostic[]=[...d.diagnostics,...facts.diagnostics];
  if(python.length) diagnostics.push({severity:"info",code:"PYTHON_PENDING",message:"Python analysis is planned for cycle 3; files are inventoried but not parsed",recoverable:true});
  const sources=[...facts.sources,...python].sort((a,b)=>a.relativePath<b.relativePath?-1:a.relativePath>b.relativePath?1:0);
  const coverage={eligible:sources.length,parsed:0,partial:0,failed:0,skipped:0};
  for(const s of sources) coverage[s.parseStatus]++;
  const configHash=sha(JSON.stringify([...d.configs].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([p,c])=>[p,sha(c)])));
  const manifestHash=sha(JSON.stringify(sources.map(s=>[s.relativePath,s.contentHash])));
  const partial=d.partial||coverage.failed>0||coverage.partial>0||coverage.skipped>0||facts.diagnostics.length>0;
  const sortId=<T extends {id:string}>(items:T[])=>items.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return Graph.parse({snapshot:{id:"snapshot:"+sha([d.rootKey,configHash,manifestHash,"index-0.1"].join("\0")),
      schemaVersion:1,analyzerVersion:"index-0.1",configHash,manifestHash,dirty:true,
      createdAt:new Date().toISOString(),status:partial?"partial":"complete",coverage},
    sources,symbols:sortId(facts.symbols),boundaries:sortId(facts.boundaries),controls:[],edges:sortId(facts.edges),diagnostics});
}
