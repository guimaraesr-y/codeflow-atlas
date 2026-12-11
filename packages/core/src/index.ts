import {Graph,type Diagnostic,type IndexProgress,type IndexPartition} from "@codeflow/contracts";
import type {Facts} from "@codeflow/analyzer-ts";
import {runStaticWorker,runPythonWorker,runSelectivePythonWorker,WorkerFailure} from "./worker-runner.js";
import {discover,sha,type Limits,type InputFile,type Discovery} from "./discovery.js";
import {findPython} from "./python-runtime.js";
import {linkHTTP} from "./integrations.js";
export {discover,readIndexedSource} from "./discovery.js";
export {findPython} from "./python-runtime.js";

const version="index-0.15";
type Partition="ts"|"python";
export interface PartitionReader {
  rootKey:string;
  readPartition(language:Partition,key:string):unknown;
  readPartitionEntry?(language:Partition,key:string):{facts:unknown;digest:string}|undefined;
  readPreviousPartition?(language:Partition):{key:string;facts:unknown}|undefined;
  readIndex?(fingerprint:string):Graph|undefined;
}
export interface SnapshotCache extends PartitionReader {
  publish(graph:Graph,parts:IndexPartition[],fingerprint?:string):Graph;
}
export interface CacheStats {reused:Partition[];analyzed:Partition[];published:boolean;snapshotReused?:boolean;pythonFilesReused?:number}
function empty():Facts{return {sources:[],symbols:[],boundaries:[],controls:[],edges:[],diagnostics:[]};}
function verified(raw:unknown,files:InputFile[]):Facts{
  const facts=raw as Facts;
  const actual=new Map(facts.sources.map(f=>[f.fileId,f]));
  if(actual.size!==files.length||facts.sources.length!==files.length||files.some(f=>{
    const a=actual.get(f.source.fileId);
    return !a||a.contentHash!==f.source.contentHash||a.relativePath!==f.source.relativePath||a.language!==f.source.language||a.size!==f.source.size||a.encoding!==f.source.encoding;
  }))throw new WorkerFailure("WORKER_SOURCE_MISMATCH");
  const coverage={eligible:facts.sources.length,parsed:0,partial:0,failed:0,skipped:0};
  for(const s of facts.sources)coverage[s.parseStatus]++;
  const g=Graph.parse({...facts,snapshot:{id:"validation",schemaVersion:1,analyzerVersion:"validation",
    configHash:"a".repeat(64),manifestHash:"a".repeat(64),dirty:true,createdAt:"2026-12-08T00:00:00Z",
    status:coverage.failed||coverage.partial||coverage.skipped?"partial":"complete",coverage}});
  const {sources,symbols,boundaries,controls,edges,diagnostics}=g;
  return {sources,symbols,boundaries,controls,edges,diagnostics};
}
function analyze(files:InputFile[],runner:()=>Facts,language:string):Facts{
  if(!files.length)return empty();
  try{return verified(runner(),files);}
  catch(error){
    return {...empty(),sources:files.map(f=>({...f.source,parseStatus:"failed"})),
      diagnostics:[{severity:"error",code:error instanceof WorkerFailure?error.code:"ANALYZER_FAILED",
        message:language+" analyzer failed; no unverified facts retained",recoverable:true}]};
  }
}
function reusePython(files:InputFile[],prior:Facts):{facts:Facts;count:number}|undefined{
  const known=new Map(prior.sources.map(s=>[s.fileId,s]));
  const candidates=files.filter(f=>known.get(f.source.fileId)?.contentHash===f.source.contentHash&&
    known.get(f.source.fileId)?.relativePath===f.source.relativePath).map(f=>f.source.fileId);
  if(!candidates.length)return undefined;
  // Connected reuse is allowed only when the module inventory is unchanged.
  // Add/delete/rename retain the previous, stricter isolated-file planner.
  const sameInventory=files.length===known.size&&files.every(f=>known.get(f.source.fileId)?.relativePath===f.source.relativePath);
  const result=runSelectivePythonWorker(files,candidates,sameInventory);
  const omitted=new Set(result.reusedFiles);
  if(!omitted.size)return {facts:verified(result.facts,files),count:0};
  const fresh=verified(result.facts,files.filter(f=>!omitted.has(f.source.fileId)));
  if(fresh.diagnostics.length||fresh.sources.some(s=>s.parseStatus!=="parsed"))return undefined;
  const symbols=prior.symbols.filter(s=>omitted.has(s.fileId));
  const symbolIds=new Set(symbols.map(s=>s.id));
  const controls=prior.controls.filter(c=>symbolIds.has(c.ownerSymbolId));
  const localIds=new Set([...omitted,...symbolIds,...controls.map(c=>c.id)]);
  const boundaries=new Map(prior.boundaries.map(b=>[b.id,b]));
  const edges=prior.edges.filter(e=>e.evidence.some(v=>omitted.has(v.fileId)));
  const usedBoundaries=new Set<string>();
  for(const e of edges){
    if(!e.evidence.every(v=>omitted.has(v.fileId)))return undefined;
    for(const id of [e.fromId,e.toId]){
      if(boundaries.has(id))usedBoundaries.add(id);
      else if(!localIds.has(id))return undefined;
    }
  }
  // Unreferenced boundaries are unusual but cannot be reconstructed safely.
  const allReferenced=new Set(prior.edges.flatMap(e=>[e.fromId,e.toId]));
  if(prior.boundaries.some(b=>!allReferenced.has(b.id)))return undefined;
  const merged:Facts={sources:[...fresh.sources,...prior.sources.filter(s=>omitted.has(s.fileId))],
    symbols:[...fresh.symbols,...symbols],controls:[...fresh.controls,...controls],
    boundaries:[...fresh.boundaries,...prior.boundaries.filter(b=>usedBoundaries.has(b.id))],
    edges:[...fresh.edges,...edges],diagnostics:[]};
  if(merged.controls.length>100000)return undefined;
  // Keep conservative output budget including Python's ASCII escaping.
  const json=JSON.stringify({protocolVersion:1,facts:merged,reusedFiles:[]});
  if(Buffer.byteLength(json)+6*(json.match(/[^\x00-\x7f]/g)?.length??0)>128*1024*1024)return undefined;
  return {facts:verified(merged,files),count:omitted.size};
}
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
function indexDiscovery(d:Discovery,limits:Partial<Limits>,cache?:PartitionReader,full=false,progress?:(event:IndexProgress)=>void,allowSnapshotReuse=false){
  if(cache&&cache.rootKey!==d.rootKey)throw new Error("Cache workspace mismatch");
  const stats:CacheStats={reused:[],analyzed:[],published:false};
  const parts:IndexPartition[]=[];
  const configHash=sha(JSON.stringify({files:[...d.configs].sort(([a],[b])=>order(a,b)).map(([p,c])=>[p,sha(c)]),limits:Object.entries(limits).sort(([a],[b])=>order(a,b))}));
  const manifest=(files:InputFile[])=>files.map(f=>[f.source.relativePath,f.source.contentHash,f.source.language]).sort((a,b)=>order(a[0]!,b[0]!));
  const js=d.files.filter(f=>f.source.language!=="python"),py=d.files.filter(f=>f.source.language==="python");
  const pythonRuntime=cache&&py.length?findPython():null;
  const runtimeKey=pythonRuntime?JSON.stringify(pythonRuntime):"unavailable";
  // Full discovery and hashing still happen before this lookup. Never trust mtimes,
  // a watcher, or a cached manifest to decide whether sources are unchanged.
  const fingerprint=sha(JSON.stringify(["snapshot-reuse-v1",version,d.rootKey,configHash,
    process.platform,process.arch,process.versions.node,runtimeKey,manifest(d.files),d.diagnostics]));
  const eligible=!d.partial&&(!py.length||pythonRuntime!==null);
  if(cache&&!full&&eligible&&allowSnapshotReuse&&cache.readIndex){
    const cached=cache.readIndex(fingerprint);
    if(cached){
      const known=new Map(cached.sources.map(s=>[s.fileId,s]));
      if(cached.snapshot.status!=="complete"||cached.snapshot.analyzerVersion!==version||
        cached.snapshot.configHash!==configHash||cached.sources.length!==d.files.length||
        JSON.stringify(cached.diagnostics)!==JSON.stringify(d.diagnostics)||d.files.some(f=>{
          const s=known.get(f.source.fileId);
          return !s||s.relativePath!==f.source.relativePath||s.contentHash!==f.source.contentHash||
            s.size!==f.source.size||s.encoding!==f.source.encoding||s.language!==f.source.language||s.parseStatus!=="parsed";
        }))throw new Error("Cached index identity mismatch");
      stats.reused=[...(js.length?["ts" as const]:[]),...(py.length?["python" as const]:[])];
      stats.snapshotReused=true;
      return {graph:cached,stats,parts:[],fingerprint};
    }
  }
  function partition(language:Partition,files:InputFile[],runner:()=>Facts,runtime:string):Facts{
    if(!files.length)return empty();
    // The Python worker receives only the discovered Python source bytes.
    // Project JSON belongs to the TypeScript virtual host and integration
    // pass; keep the full snapshot fingerprint and integration recomputation.
    // Retain discovery limits in the key and never reuse partial discovery.
    const inputs=language==="python"?["python-input-v2",Object.entries(limits).sort(([a],[b])=>order(a,b))]:configHash;
    const keyFor=(items:InputFile[])=>sha(JSON.stringify([version,d.rootKey,language,runtime,inputs,manifest(items)]));
    const key=keyFor(files);
    if(cache&&!full&&!d.partial&&runtime!=="unavailable"){
      const entry=cache.readPartitionEntry?.(language,key);
      const raw=cache.readPartitionEntry?entry?.facts:cache.readPartition(language,key);
      if(raw!==undefined){
        const facts=verified(raw,files);
        if(facts.sources.every(s=>s.parseStatus==="parsed")&&!facts.diagnostics.length){
          stats.reused.push(language);
          // The writer must recheck this exact digest inside its transaction.
          parts.push(entry?{language,key,retainedDigest:entry.digest}:{language,key,facts});
          return facts;
        }
      }
    }
    stats.analyzed.push(language);
    let selective:Facts|undefined;
    if(language==="python"&&cache?.readPreviousPartition&&!full&&!d.partial&&runtime!=="unavailable"){
      const previous=cache.readPreviousPartition(language);
      if(previous){
        const prior=previous.facts as Facts;
        const oldFiles=prior.sources.map(source=>({source}));
        if(previous.key===keyFor(oldFiles)){
          const validated=verified(prior,oldFiles);
          if(!validated.diagnostics.length&&validated.sources.every(s=>s.parseStatus==="parsed")){
            try{
              const reused=reusePython(files,validated);
              if(reused){selective=reused.facts;stats.pythonFilesReused=reused.count;}
            }catch{
              // A malformed or incomplete selective result is never accepted.
              // Retry the ordinary bounded worker; cache integrity errors above
              // are still fatal rather than silently trusting a corrupt row.
            }
          }
        }
      }
    }
    const facts=selective??analyze(files,runner,language);
    parts.push({language,key,facts});
    return facts;
  }
  progress?.({phase:"typescript",files:js.length});
  const facts=partition("ts",js,()=>runStaticWorker(js,d.configs),process.versions.node);
  progress?.({phase:"python",files:py.length});
  const python=partition("python",py,()=>runPythonWorker(py),runtimeKey);
  const diagnostics:Diagnostic[]=[...d.diagnostics,...facts.diagnostics,...python.diagnostics];
  const sources=[...facts.sources,...python.sources].sort((a,b)=>order(a.relativePath,b.relativePath));
  const coverage={eligible:sources.length,parsed:0,partial:0,failed:0,skipped:0};
  for(const s of sources)coverage[s.parseStatus]++;
  const manifestHash=sha(JSON.stringify(sources.map(s=>[s.relativePath,s.contentHash])));
  progress?.({phase:"integrations",files:sources.length});
  const links=linkHTTP({sources,symbols:[...facts.symbols,...python.symbols],boundaries:[...facts.boundaries,...python.boundaries],edges:[...facts.edges,...python.edges]},d.configs.get("codeflow.config.json"));
  diagnostics.push(...links.diagnostics);
  const partial=links.diagnostics.length>0||d.partial||coverage.failed>0||coverage.partial>0||coverage.skipped>0||facts.diagnostics.length>0||python.diagnostics.length>0;
  const sortId=<T extends {id:string}>(items:T[])=>items.sort((a,b)=>order(a.id,b.id));
  const graphFacts={sources,symbols:sortId([...facts.symbols,...python.symbols]),boundaries:sortId([...facts.boundaries,...python.boundaries]),
    controls:sortId([...facts.controls,...python.controls]),edges:sortId([...facts.edges,...python.edges,...links.edges]),diagnostics};
  progress?.({phase:"validation",files:sources.length});
  const graph=Graph.parse({snapshot:{id:"snapshot:"+sha([d.rootKey,configHash,manifestHash,version,partial?"partial":"complete",sha(JSON.stringify(graphFacts))].join("\0")),
      schemaVersion:1,analyzerVersion:version,configHash,manifestHash,dirty:true,
      createdAt:new Date().toISOString(),status:partial?"partial":"complete",coverage},...graphFacts});
  return {graph,stats,parts:graph.snapshot.status==="complete"?parts:[],fingerprint:eligible?fingerprint:undefined};
}
export function indexWorkspace(path:string,limits:Partial<Limits>={},progress?:(event:IndexProgress)=>void):Graph{
  progress?.({phase:"discovery"});
  return indexDiscovery(discover(path,limits),limits,undefined,false,progress).graph;
}
export function indexWithCache(path:string,cache:SnapshotCache,options:{full?:boolean;limits?:Partial<Limits>;progress?:(event:IndexProgress)=>void}={}){
  const limits=options.limits??{};
  options.progress?.({phase:"discovery"});
  const {graph,stats,parts,fingerprint}=indexDiscovery(discover(path,limits),limits,cache,options.full??false,options.progress,true);
  if(stats.snapshotReused)return {graph,stats};
  if(graph.snapshot.status==="complete"){
    const canonical=cache.publish(graph,parts,fingerprint);stats.published=true;return {graph:canonical,stats};
  }
  return {graph,stats};
}
// Preparation is read-only: the caller owns the final transactional publication.
export function prepareIndexWithCache(path:string,cache:PartitionReader,progress?:(event:IndexProgress)=>void){
  progress?.({phase:"discovery"});
  return indexDiscovery(discover(path),{},cache,false,progress,true);
}
