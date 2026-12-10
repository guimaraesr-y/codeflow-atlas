import {useEffect,useMemo,useState,useRef,useLayoutEffect,type FormEvent} from "react";
import {createRoot} from "react-dom/client";
import {ReactFlow,Background,Controls,MiniMap,MarkerType,Position,type Viewport,type Node,type Edge} from "@xyflow/react";
import type {Graph,SymbolNode,StoredView,WorkspacePreferences,IndexProgress} from "@codeflow/contracts";
import type {GraphQuery,QueryMode,Direction} from "@codeflow/query";
import "@xyflow/react/dist/style.css";
import "./style.css";
import type {Point,LayoutRequest,LayoutResponse} from "./layout.worker";
import {downloadText,exportDiagram} from "./export-view";

type Workspace={name:string;snapshot:Graph["snapshot"];capabilities?:{reindex:boolean;savedViews?:boolean;preferences?:boolean};counts:{symbols:number;edges:number;entries:number}};
type DiagnosticItem=Graph["diagnostics"][number]&{relativePath?:string};
type Coverage=Graph["snapshot"]["coverage"];
type ReindexFailure={coverage:Coverage;total:number;items:DiagnosticItem[]};
type IndexJob={progress?:IndexProgress;failure?:ReindexFailure;id:string;status:"running"|"cancelling"|"cancelled"|"completed"|"failed";startedAt:string;finishedAt?:string;snapshotId:string;resultSnapshotId?:string;error?:string};
type JobResponse={job:IndexJob|null};
const phaseLabels={discovery:"Discovering files",typescript:"Analyzing JavaScript / TypeScript",python:"Analyzing Python",integrations:"Linking integrations",validation:"Validating graph"} satisfies Record<IndexProgress["phase"],string>;
function IndexPhases({job}:{job:IndexJob}){
  const phases=Object.keys(phaseLabels) as IndexProgress["phase"][];
  const at=job.progress?phases.indexOf(job.progress.phase):-1;
  return <div className="index-phases" aria-label="Indexing phases">
    {phases.map((phase,i)=><span key={phase} className={i<at||job.status==="completed"?"phase-done":i===at?"phase-current":""} aria-current={i===at&&job.status==="running"?"step":undefined}>{i<at||job.status==="completed"?"✓ ":i===at?"● ":"○ "}{phaseLabels[phase]}</span>)}
    {job.progress?.files!==undefined&&<small>{job.progress.files} files in this phase scope (not files completed)</small>}
  </div>;
}
type GraphFilter={resolutions?:Graph["edges"][number]["resolution"][];languages?:Graph["sources"][number]["language"][];pathPrefix?:string;includeTests?:boolean;includeBoundaries?:boolean};
const emptyFilter:GraphFilter={};
const confidenceOptions=["resolved","inferred","ambiguous","unresolved","external"] as const;
const languageOptions=["javascript","typescript","python"] as const;
function GraphFilters({value,onApply}:{value:GraphFilter;onApply:(filter:GraphFilter)=>void}){
  const [draft,setDraft]=useState<GraphFilter>(value);
  const [prefix,setPrefix]=useState(value.pathPrefix??"");
  const [error,setError]=useState("");
  function apply(e:FormEvent){
    e.preventDefault();const path=prefix.trim();
    if(path&&(path.length>4096||path.includes("\\")||path.includes(":")||path.split("/").some(s=>!s||s==="."||s===".."))){setError("Use a relative path such as src/services, without traversal.");return;}
    const next={...draft};delete next.pathPrefix;if(path)next.pathPrefix=path;
    setError("");onApply(next);
  }
  function toggle<K extends "resolutions"|"languages">(key:K,item:NonNullable<GraphFilter[K]>[number],all:readonly NonNullable<GraphFilter[K]>[number][]){
    const values=new Set<string>(draft[key]??all);if(values.has(item))values.delete(item);else values.add(item);
    setDraft(current=>{const next={...current};if(values.size===all.length)delete next[key];else Object.assign(next,{[key]:[...values]});return next;});
  }
  return <form className="graph-filter-form" onSubmit={apply}>
    <fieldset><legend>Confidence</legend>{confidenceOptions.map(item=><label key={item}><input type="checkbox" checked={(draft.resolutions??confidenceOptions).includes(item)} onChange={()=>toggle("resolutions",item,confidenceOptions)}/>{item}</label>)}</fieldset>
    <fieldset><legend>Language</legend>{languageOptions.map(item=><label key={item}><input type="checkbox" checked={(draft.languages??languageOptions).includes(item)} onChange={()=>toggle("languages",item,languageOptions)}/>{item}</label>)}</fieldset>
    <label className="prefix-filter">Path prefix<input value={prefix} onChange={e=>setPrefix(e.target.value)} placeholder="src/services" maxLength={4096}/></label>
    <fieldset><legend>Scope</legend><label><input type="checkbox" checked={draft.includeTests!==false} onChange={e=>setDraft({...draft,includeTests:e.target.checked})}/>Include tests</label><label><input type="checkbox" checked={draft.includeBoundaries!==false} onChange={e=>setDraft({...draft,includeBoundaries:e.target.checked})}/>Include boundaries</label></fieldset>
    <div className="filter-actions"><button type="submit">Apply filters</button><button type="button" onClick={()=>{setDraft(emptyFilter);setPrefix("");setError("");onApply(emptyFilter);}}>Reset filters</button></div>
    {error&&<p className="notice" role="alert">{error}</p>}
    <p className="muted">Filters apply to traversal, not just display. A filtered path may differ from the unfiltered graph.</p>
  </form>;
}
type Hit={symbol:SymbolNode;source:Graph["sources"][number];handlerCount?:number;unresolvedHandlers?:number};
type Results={items:Hit[];total:number;cursor:string|null};
type Flow=ReturnType<GraphQuery["neighbors"]>;
type CFG=ReturnType<GraphQuery["cfg"]>;
type PathResult=ReturnType<GraphQuery["path"]>;
type FileGraph=ReturnType<GraphQuery["fileGraph"]>;
function fileDisplay(result:FileGraph):DisplayGraph{
  // Aggregation is a view projection; preserve original evidence, kind and confidence.
  const byId=new Map(result.edges.map(e=>[e.id,e]));
  const edges:Graph["edges"]=result.groups.flatMap(group=>{
    const originals=group.edgeIds.flatMap(id=>{const e=byId.get(id);return e?[e]:[];});
    if(!originals.length)return [];
    const evidence=originals.flatMap(e=>e.evidence);
    return [{id:"file-group:"+originals[0]!.id,fromId:group.fromFileId,toId:group.toFileId,
      kind:group.kind,resolution:group.resolution,evidence:evidence.slice(0,50),
      attributes:{occurrences:group.count,evidenceCount:evidence.length}}];
  });
  return {roots:[],nodes:result.files.map((source,i)=>({id:source.fileId,distance:i%4,node:source,source})),
    edges,truncated:result.truncated,truncationReason:result.truncationReason};
}
type PathEndpoint={id:string;label:string;path:string};
type PathPair={from:PathEndpoint;to:PathEndpoint};
type ViewRecipe={snapshotId:string;root:string|null;mode:QueryMode;direction:Direction;depth:number;filter:GraphFilter;
  fileGraph:boolean;fileMode:QueryMode;pathPair:PathPair|null;pathDepth:number;
  cfgOwner:{symbol:SymbolNode;source:Graph["sources"][number]}|null};
type HistoryEntry={recipe:ViewRecipe;label:string};
type NavigationHistory={items:HistoryEntry[];index:number};
const emptyHistory:NavigationHistory={items:[],index:-1};
function recordHistory(history:NavigationHistory,entry:HistoryEntry):NavigationHistory{
  const key=JSON.stringify(entry.recipe);
  if(history.items[history.index]&&JSON.stringify(history.items[history.index]!.recipe)===key)return history;
  const items=[...history.items.slice(0,history.index+1),entry].slice(-30);
  return {items,index:items.length-1};
}
function pathDisplay(result:PathResult):DisplayGraph{
  return {roots:result.nodes.length?[result.from]:[],nodes:result.nodes.map((n,distance)=>({...n,distance})),
    edges:result.edges,truncated:result.truncated,truncationReason:result.truncationReason};
}
type GroupMode="none"|"file"|"directory";
type ViewNode=Flow["nodes"][number]&{group?:{mode:Exclude<GroupMode,"none">;label:string;members:Flow["nodes"];internalCount:number}};
type DisplayGraph=Omit<Pick<Flow,"nodes"|"edges"|"roots"|"truncated"|"truncationReason">,"nodes">&{nodes:ViewNode[]};
function groupDisplay(graph:DisplayGraph,mode:Exclude<GroupMode,"none">):DisplayGraph{
  const byId=new Map<string,string>(),groups=new Map<string,ViewNode>();
  const nodes:ViewNode[]=[];
  const count=(e:Graph["edges"][number])=>typeof e.attributes.occurrences==="number"?e.attributes.occurrences:1;
  for(const n of graph.nodes){
    if(!n.source){nodes.push(n);byId.set(n.id,n.id);continue;}
    const path=n.source.relativePath;
    const label=mode==="file"?path:path.includes("/")?path.slice(0,path.lastIndexOf("/")):".";
    const id="view-group:"+mode+":"+label;
    byId.set(n.id,id);
    const existing=groups.get(id);
    if(existing){existing.group!.members.push(n);existing.distance=Math.min(existing.distance,n.distance);}
    else{
      const group:ViewNode={id,node:n.source,source:null,distance:n.distance,group:{mode,label,members:[n],internalCount:0}};
      groups.set(id,group);nodes.push(group);
    }
  }
  const edges=new Map<string,Graph["edges"][number]>();
  for(const e of graph.edges){
    const from=byId.get(e.fromId),to=byId.get(e.toId);
    if(!from||!to)continue;
    if(from===to&&groups.has(from)){groups.get(from)!.group!.internalCount+=count(e);continue;}
    const key=JSON.stringify([from,to,e.kind,e.resolution]);
    const old=edges.get(key),total=typeof e.attributes.evidenceCount==="number"?e.attributes.evidenceCount:e.evidence.length;
    if(old){
      old.attributes.occurrences=Number(old.attributes.occurrences)+count(e);
      old.attributes.evidenceCount=Number(old.attributes.evidenceCount)+total;
      old.evidence=[...old.evidence,...e.evidence].slice(0,50);
    }else edges.set(key,{id:"view-edge:"+e.id,fromId:from,toId:to,kind:e.kind,resolution:e.resolution,evidence:e.evidence.slice(0,50),
      attributes:{occurrences:count(e),evidenceCount:total,viewAggregate:true}});
  }
  return {...graph,nodes,edges:[...edges.values()],roots:[...new Set(graph.roots.map(id=>byId.get(id)??id))]};
}
function cfgDisplay(cfg:CFG,source:Graph["sources"][number]):DisplayGraph{
  const roots=cfg.nodes.filter(n=>n.kind==="entry").map(n=>n.id);
  const byId=new Map(cfg.nodes.map(n=>[n.id,n])),adj=new Map<string,Graph["edges"]>();
  for(const edge of cfg.edges){const list=adj.get(edge.fromId)??[];list.push(edge);adj.set(edge.fromId,list);}
  const distances=new Map(roots.map(id=>[id,0])),queue=[...roots];
  for(let i=0;i<queue.length;i++){
    const current=queue[i]!;
    for(const edge of adj.get(current)??[])if(!distances.has(edge.toId)){distances.set(edge.toId,distances.get(current)!+1);queue.push(edge.toId);}
  }
  // Unreachable blocks remain visible, not silently removed.
  const last=Math.max(0,...distances.values())+1;
  for(const n of cfg.nodes)if(!distances.has(n.id)){distances.set(n.id,last);queue.push(n.id);}
  const ids=queue.slice(0,200),included=new Set(ids);
  const edges=cfg.edges.filter(e=>included.has(e.fromId)&&included.has(e.toId));
  const truncated=ids.length<cfg.nodes.length||edges.length>500;
  return {roots,nodes:ids.map(id=>({id,distance:distances.get(id)!,node:byId.get(id)!,source})),edges:edges.slice(0,500),truncated,truncationReason:truncated?"CFG display budget":null};
}
async function api<T>(path:string,signal?:AbortSignal,body?:unknown):Promise<T>{
  const response=await fetch(path,{credentials:"same-origin",...(signal?{signal}:{}),...(body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json","X-Atlas-CSRF":"1"},body:JSON.stringify(body)})});
  if(!response.ok){const data=await response.json().catch(()=>null) as {error?:{message?:string}}|null;throw new Error(data?.error?.message??"Request failed");}
  return response.json() as Promise<T>;
}
const fail=(e:unknown)=>e instanceof Error?e.message:"Unexpected error";
const isAbort=(e:unknown)=>e instanceof Error&&e.name==="AbortError";
function name(n:ViewNode){return n.group?n.group.label: "name" in n.node?n.node.name:"label" in n.node?n.node.label:"relativePath" in n.node?n.node.relativePath:n.id;}
function layout(flow:DisplayGraph,selected:string|null,positions?:Record<string,Point>){
  const rows=new Map<number,number>(),vertical=flow.nodes.some(n=>"ownerSymbolId" in n.node);
  const nodes:Node[]=flow.nodes.map(n=>{
    const column=n.distance,row=rows.get(column)??0;rows.set(column,row+1);
    const kind=n.group?n.group.mode+" group":"kind" in n.node?n.node.kind:"file";
    return {id:n.id,position:positions?.[n.id]??(vertical?{x:row*275,y:column*190}:{x:column*350,y:row*125}),className:"atlas-node "+("ownerSymbolId" in n.node?"cfg-"+n.node.kind+" ":"")+(flow.roots.includes(n.id)?"root-node":"")+(selected===n.id?" selected-node":""),
      data:{label:<div className="node-content"><span className="node-kind">{kind}</span><strong>{name(n)}</strong><small>{n.group?n.group.members.length+" members · "+n.group.internalCount+" internal relations":n.source?.relativePath??"Boundary"}{"span" in n.node&&n.node.span?":"+n.node.span.start.line:""}</small></div>},sourcePosition:vertical?Position.Bottom:Position.Right,targetPosition:vertical?Position.Top:Position.Left,draggable:false};
  });
  const edges:Edge[]=flow.edges.map(e=>({id:e.id,source:e.fromId,target:e.toId,label:typeof e.attributes.occurrences==="number"?e.kind+" ×"+e.attributes.occurrences:({"control_true":"true","control_false":"false","control_exception":"exception","control_next":"next"} as Record<string,string>)[e.kind]??e.kind,
    markerEnd:{type:MarkerType.ArrowClosed},style:{stroke:e.kind==="control_true"?"#58b89a":e.kind==="control_false"?"#d48a88":e.kind==="control_exception"?"#d5aa67":e.resolution==="resolved"?"#8999b3":"#c09b55",strokeWidth:1.5,...(e.resolution==="resolved"?{}:{strokeDasharray:"5 5"})}}));
  return {nodes,edges};
}
type SourceRequest={fileId:string;span:SymbolNode["span"];hash:string};
function SourcePreview({request,snapshotId}:{request:SourceRequest;snapshotId:string}){
  const [result,setResult]=useState<{source:Graph["sources"][number];text:string}|null>(null),[error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();setResult(null);setError("");
    void api<{source:Graph["sources"][number];text:string}>("/v1/source/"+encodeURIComponent(request.fileId)+"?"+new URLSearchParams({snapshotId}),controller.signal)
      .then(data=>{if(controller.signal.aborted)return;if(data.source.contentHash!==request.hash)throw new Error("Stale evidence hash");setResult(data);})
      .catch(e=>{if(!isAbort(e))setError(fail(e));});
    return ()=>controller.abort();
  },[request,snapshotId]);
  if(error)return <p role="alert" className="notice">{error}</p>;
  if(!result)return <p role="status" className="muted">Reading verified source…</p>;
  const lines=result.text.split(/\r\n|\r|\n/),start=Math.max(0,request.span.start.line-7),end=Math.min(lines.length,start+32);
  return <section className="source-preview"><div className="section-label">VERIFIED SOURCE</div><p className="path-text">{result.source.relativePath}:{request.span.start.line}</p>
    <div className="code-window" role="region" tabIndex={0} aria-label="Source code">{lines.slice(start,end).map((line,i)=><div key={i+start} className={i+start+1>=request.span.start.line&&i+start+1<=request.span.end.line?"code-line highlighted":"code-line"}><span>{i+start+1}</span><code>{line.slice(0,1200)}{line.length>1200?" …":""}</code></div>)}</div>
    <small>Lines {start+1}–{end} of {lines.length} · hash verified</small></section>;
}
type FileHit={source:Graph["sources"][number];symbolCount:number};
type Page<T>={items:T[];total:number;nextOffset:number|null};
function FileNavigator({snapshotId,root,onOpen,onView}:{snapshotId:string;root:string|null;onOpen:(id:string)=>void;onView:(source:Graph["sources"][number])=>void}){
  const [offset,setOffset]=useState(0),[files,setFiles]=useState<Page<FileHit>|null>(null),[file,setFile]=useState<string|null>(null);
  const [symbols,setSymbols]=useState<Page<SymbolNode>|null>(null),[symbolOffset,setSymbolOffset]=useState(0);
  const [fileError,setFileError]=useState(""),[symbolError,setSymbolError]=useState("");
  useEffect(()=>{
    const c=new AbortController();setFiles(null);setFileError("");setFile(null);
    void api<Page<FileHit>>("/v1/files?"+new URLSearchParams({snapshotId,offset:String(offset),limit:"50"}),c.signal)
      .then(data=>{if(!c.signal.aborted)setFiles(data);}).catch(e=>{if(!isAbort(e))setFileError(fail(e));});
    return ()=>c.abort();
  },[snapshotId,offset]);
  useEffect(()=>{
    if(!file)return;
    const c=new AbortController();setSymbols(null);setSymbolError("");
    void api<Page<SymbolNode>>("/v1/files/"+encodeURIComponent(file)+"/symbols?"+new URLSearchParams({snapshotId,offset:String(symbolOffset),limit:"50"}),c.signal)
      .then(data=>{if(!c.signal.aborted)setSymbols(data);}).catch(e=>{if(!isAbort(e))setSymbolError(fail(e));});
    return ()=>c.abort();
  },[snapshotId,file,symbolOffset]);
  return <>
    <div className="result-count">{files?files.total+" indexed files":fileError?"Files unavailable":"Loading files…"}</div>
    {fileError&&<p className="notice" role="alert">{fileError}</p>}
    <div className="result-list">
      {files?.items.map(({source,symbolCount})=><div className="file-item" key={source.fileId}>
        <button className={"result file-toggle "+(file===source.fileId?"active":"")} aria-expanded={file===source.fileId} onClick={()=>{setSymbols(null);setSymbolOffset(0);setFile(file===source.fileId?null:source.fileId);}}>
          <span className="kind">{source.language} · {source.parseStatus}</span><strong>{file===source.fileId?"▾":"▸"} {source.relativePath}</strong><small>{symbolCount} symbols</small>
        </button>
        {file===source.fileId&&<div className="file-children">
          <button className="file-source" onClick={()=>onView(source)}>View file source</button>
          {symbolError&&<p className="notice" role="alert">{symbolError}</p>}
          {!symbols&&!symbolError&&<p className="muted">Loading symbols…</p>}
          {symbols?.items.map(s=><button className={"result file-symbol "+(root===s.id?"active":"")} key={s.id} onClick={()=>onOpen(s.id)}><span className="kind">{s.kind}</span><strong>{s.name}</strong><small>Line {s.span.start.line}</small></button>)}
          {symbols?.total===0&&<p className="muted">No indexed symbols in this file.</p>}
          {symbols&&(symbolOffset>0||symbols.nextOffset!==null)&&<div className="page-nav"><button disabled={!symbolOffset} onClick={()=>{setSymbols(null);setSymbolOffset(Math.max(0,symbolOffset-50));}}>Prev</button><button disabled={symbols.nextOffset===null} onClick={()=>{if(symbols.nextOffset!==null){setSymbols(null);setSymbolOffset(symbols.nextOffset);}}}>Next</button></div>}
        </div>}
      </div>)}
      {files?.total===0&&<p className="muted empty-list">No supported files indexed in this workspace.</p>}
    </div>
    {files&&(offset>0||files.nextOffset!==null)&&<div className="page-nav"><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-50))}>Prev</button><span>{offset+1}–{offset+files.items.length}</span><button disabled={files.nextOffset===null} onClick={()=>{if(files.nextOffset!==null)setOffset(files.nextOffset);}}>Next</button></div>}
  </>;
}
function CoverageSummary({coverage}:{coverage:Coverage}){
  return <div className="coverage-summary">{(["eligible","parsed","partial","failed","skipped"] as const).map(key=><div key={key}><strong>{coverage[key]}</strong><span>{key}</span></div>)}</div>;
}
function DiagnosticRows({items}:{items:DiagnosticItem[]}){
  return <div className="diagnostic-rows">{items.map((d,i)=><article className={"diagnostic "+d.severity} key={i}>
    <span className="kind">{d.severity} · {d.code}</span><p>{d.message}</p>
    {d.relativePath&&<small className="path-text">{d.relativePath}{d.span?":"+d.span.start.line:""}</small>}
    <small>{d.recoverable?"Recoverable":"Not recoverable"}</small>
  </article>)}</div>;
}
function DiagnosticsPanel({workspace,job}:{workspace:Workspace;job:IndexJob|null}){
  const [severity,setSeverity]=useState<"all"|"info"|"warning"|"error">("all"),[offset,setOffset]=useState(0);
  const [page,setPage]=useState<Page<DiagnosticItem>|null>(null),[error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();setPage(null);setError("");
    const params=new URLSearchParams({offset:String(offset),limit:"50"});if(severity!=="all")params.set("severity",severity);
    void api<Page<DiagnosticItem>>("/v1/snapshots/"+encodeURIComponent(workspace.snapshot.id)+"/diagnostics?"+params,controller.signal)
      .then(data=>{if(!controller.signal.aborted)setPage(data);}).catch(e=>{if(!isAbort(e))setError(fail(e));});
    return ()=>controller.abort();
  },[workspace.snapshot.id,severity,offset]);
  return <section className="diagnostics-panel" aria-label="Snapshot diagnostics">
    <h2>Index coverage</h2><CoverageSummary coverage={workspace.snapshot.coverage}/>
    <p className="muted">{workspace.snapshot.status==="partial"?"Partial index: some information may be missing.":"Complete snapshot within configured analysis scope."}</p>
    <label>Severity <select aria-label="Diagnostic severity" value={severity} onChange={e=>{setOffset(0);setSeverity(e.target.value as typeof severity);}}><option value="all">All</option><option value="info">Info</option><option value="warning">Warning</option><option value="error">Error</option></select></label>
    {error&&<p role="alert" className="notice">{error}</p>}
    {!page&&!error&&<p role="status">Loading diagnostics…</p>}
    {page&&<><p className="muted">{page.total} diagnostics</p><DiagnosticRows items={page.items}/>
      {page.total===0&&<p>No diagnostics for this filter.</p>}
      {(offset>0||page.nextOffset!==null)&&<div className="page-nav"><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-50))}>Prev</button><button disabled={page.nextOffset===null} onClick={()=>{if(page.nextOffset!==null)setOffset(page.nextOffset);}}>Next</button></div>}</>}
    {job?.failure&&<section className="failed-diagnostics"><h2>Rejected reindex</h2><p className="notice">Partial result was not published. Previous snapshot retained.</p>
      <CoverageSummary coverage={job.failure.coverage}/><p className="muted">{job.failure.total} diagnostics in rejected result · first {job.failure.items.length} shown</p><DiagnosticRows items={job.failure.items}/></section>}
  </section>;
}
function App(){
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[error,setError]=useState(""),[listError,setListError]=useState(""),[flowError,setFlowError]=useState("");
  const [job,setJob]=useState<IndexJob|null>(null),[jobError,setJobError]=useState(""),[jobPending,setJobPending]=useState(false);
  const jobEpoch=useRef(0),jobAction=useRef(false);
  const [theme,setTheme]=useState<"dark"|"light">("dark");
  const [defaultDepth,setDefaultDepth]=useState(2),[prefBusy,setPrefBusy]=useState(false),[prefError,setPrefError]=useState("");
  const prefLock=useRef(false);
  const [query,setQuery]=useState(""),[submitted,setSubmitted]=useState(""),[tab,setTab]=useState<"entries"|"search"|"files"|"diagnostics">("entries");
  const [results,setResults]=useState<Results|null>(null),[root,setRoot]=useState<string|null>(null),[selected,setSelected]=useState<string|null>(null);
  const [mode,setMode]=useState<QueryMode>("calls"),[direction,setDirection]=useState<Direction>("out"),[depth,setDepth]=useState(2);
  const [flow,setFlow]=useState<DisplayGraph|null>(null),[busy,setBusy]=useState(false),[listBusy,setListBusy]=useState(false);
  const [savedViews,setSavedViews]=useState<StoredView[]>([]),[savedNotice,setSavedNotice]=useState("");
  const [viewName,setViewName]=useState(""),[viewError,setViewError]=useState(""),[viewBusy,setViewBusy]=useState(false);
  const viewInput=useRef<HTMLInputElement>(null);
  const [navigation,setNavigation]=useState<NavigationHistory>(emptyHistory);
  const [groupMode,setGroupMode]=useState<GroupMode>("none");
  const [graphFilter,setGraphFilter]=useState<GraphFilter>(emptyFilter),[filterOpen,setFilterOpen]=useState(false);
  const [fileGraphActive,setFileGraphActive]=useState(false),[fileMode,setFileMode]=useState<QueryMode>("dependencies");
  const [pathStart,setPathStart]=useState<PathEndpoint|null>(null),[pathPair,setPathPair]=useState<PathPair|null>(null);
  const [pathStatus,setPathStatus]=useState<PathResult["status"]|"">(""),[pathDepth,setPathDepth]=useState(20);
  const [cfgOwner,setCfgOwner]=useState<{symbol:SymbolNode;source:Graph["sources"][number]}|null>(null),[cfgStatus,setCfgStatus]=useState("");
  const [selectedEdge,setSelectedEdge]=useState<string|null>(null),[sourceRequest,setSourceRequest]=useState<SourceRequest|null>(null);
  const visibleFlow=useMemo(()=>flow&&groupMode!=="none"&&!cfgOwner&&!pathPair?groupDisplay(flow,groupMode):flow,[flow,groupMode,cfgOwner,pathPair]);
  const [arrangement,setArrangement]=useState<{flow:DisplayGraph;positions:Record<string,Point>}|null>(null),[layoutStatus,setLayoutStatus]=useState("Grid layout");
  useEffect(()=>{
    if(!visibleFlow?.nodes.length)return;
    setLayoutStatus("Arranging…");
    if(visibleFlow.nodes.length>200||visibleFlow.edges.length>500){setLayoutStatus("Grid fallback");return;}
    let active=true,worker:Worker|undefined;
    const finish=()=>{worker?.terminate();};
    const timer=setTimeout(()=>{if(active){active=false;setLayoutStatus("Grid fallback");finish();}},2000);
    try{
      worker=new Worker(new URL("./layout.worker.ts",import.meta.url),{type:"module"});
      worker.onmessage=(event:MessageEvent<LayoutResponse>)=>{
        if(!active)return;
        const data=event.data;
        if("positions" in data&&visibleFlow.nodes.every(n=>{const p=data.positions[n.id];return p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&Math.abs(p.x)<100000&&Math.abs(p.y)<100000;})){
          setArrangement({flow:visibleFlow,positions:data.positions});setLayoutStatus("ELK layout");
        }else setLayoutStatus("Grid fallback");
        active=false;clearTimeout(timer);finish();
      };
      worker.onerror=()=>{if(active){active=false;clearTimeout(timer);setLayoutStatus("Grid fallback");finish();}};
      worker.postMessage({direction:visibleFlow.nodes.some(n=>"ownerSymbolId" in n.node)?"DOWN":"RIGHT",nodes:visibleFlow.nodes.map(n=>n.id),edges:visibleFlow.edges.map(e=>({id:e.id,source:e.fromId,target:e.toId}))} satisfies LayoutRequest);
    }catch{active=false;clearTimeout(timer);finish();setLayoutStatus("Grid fallback");}
    return ()=>{active=false;clearTimeout(timer);finish();};
  },[visibleFlow]);
  useEffect(()=>{
    const controller=new AbortController();
    async function boot(){
      try{
        const bootstrap=new URLSearchParams(location.hash.slice(1)).get("bootstrap");
        if(bootstrap){history.replaceState(null,"",location.pathname);await api("/v1/session",controller.signal,{token:bootstrap});}
        const current=await api<Workspace>("/v1/workspaces/current",controller.signal);
        if(current.capabilities?.preferences){
          try{const prefs=await api<WorkspacePreferences>("/v1/preferences",controller.signal);if(controller.signal.aborted)return;setTheme(prefs.theme);setDefaultDepth(prefs.defaultDepth);setDepth(prefs.defaultDepth);}
          catch(e){if(isAbort(e))return;setPrefError(fail(e));}
        }
        if(controller.signal.aborted)return;
        if(current.counts.entries===0)setTab("files");
        setWorkspace(current);
      }catch(e){if(!isAbort(e))setError(fail(e));}
    }
    void boot();return ()=>controller.abort();
  },[]);
  useEffect(()=>{document.documentElement.dataset.theme=theme;},[theme]);
  async function updatePreferences(prefs:WorkspacePreferences){
    if(prefLock.current)return;
    if(!workspace?.capabilities?.preferences){setTheme(prefs.theme);setDefaultDepth(prefs.defaultDepth);return;}
    prefLock.current=true;setPrefBusy(true);setPrefError("");
    try{
      const saved=await api<WorkspacePreferences>("/v1/preferences",undefined,prefs);
      setTheme(saved.theme);setDefaultDepth(saved.defaultDepth);
    }catch(e){setPrefError(fail(e));}
    finally{prefLock.current=false;setPrefBusy(false);}
  }
  const snapshotId=workspace?.snapshot.id,canReindex=workspace?.capabilities?.reindex===true;
  useEffect(()=>{
    if(!snapshotId||!canReindex)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      const epoch=jobEpoch.current;
      let delay=1500;
      try{
        if(jobAction.current)return;
        const data=await api<JobResponse>("/v1/jobs/current",controller.signal);
        if(controller.signal.aborted||jobAction.current||epoch!==jobEpoch.current)return;
        setJob(data.job);
        if(data.job?.status==="running"||data.job?.status==="cancelling")delay=500;
        if(data.job?.status==="completed"&&data.job.resultSnapshotId!==snapshotId){
          const next=await api<Workspace>("/v1/workspaces/current",controller.signal);
          if(controller.signal.aborted||jobAction.current||epoch!==jobEpoch.current)return;
          if(next.snapshot.id!==snapshotId){
            // No IDs, paths, cursors, or graph fragments cross snapshot generations.
            setFlow(null);setRoot(null);setSelected(null);setSelectedEdge(null);setSourceRequest(null);
            setCfgOwner(null);setCfgStatus("");setPathStart(null);setPathPair(null);setPathStatus("");setFileGraphActive(false);
            setResults(null);setQuery("");setSubmitted("");setListError("");setFlowError("");setBusy(false);setListBusy(false);
            setArrangement(null);setNavigation(emptyHistory);setViewError("");setViewName("");setGroupMode("none");setGraphFilter(emptyFilter);setFilterOpen(false);setTab(next.counts.entries?"entries":"files");setWorkspace(next);
          }
        }
      }catch(e){if(!isAbort(e)&&epoch===jobEpoch.current)setJobError(fail(e));}
      finally{if(!controller.signal.aborted)timer=setTimeout(()=>void poll(),delay);}
    }
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[snapshotId,canReindex]);
  async function jobRequest(cancel:boolean){
    if(!workspace||!canReindex||jobAction.current||cancel&&!job)return;
    jobAction.current=true;jobEpoch.current++;setJobPending(true);setJobError("");
    try{
      const data=await api<JobResponse>(cancel?"/v1/jobs/"+encodeURIComponent(job!.id)+"/cancel":"/v1/jobs/reindex",undefined,cancel?{}:{snapshotId:workspace.snapshot.id});
      setJob(data.job);
    }catch(e){setJobError(fail(e));}
    finally{jobAction.current=false;jobEpoch.current++;setJobPending(false);}
  }
  const jobActive=job?.status==="running"||job?.status==="cancelling";
  useEffect(()=>{
    if(!workspace||tab==="files"||tab==="diagnostics")return;
    const controller=new AbortController();
    setListBusy(true);setListError("");
    const params=new URLSearchParams({snapshotId:workspace.snapshot.id,limit:"50"});
    if(tab==="search")params.set("q",submitted);
    void api<Results>((tab==="entries"?"/v1/entries":"/v1/search")+"?"+params,controller.signal).then(data=>{
      if(controller.signal.aborted)return;
      setResults(data);
      if(tab==="entries"&&data.items[0])setRoot(current=>current??data.items[0]!.symbol.id);
    }).catch(e=>{if(!isAbort(e))setListError(fail(e));}).finally(()=>{if(!controller.signal.aborted)setListBusy(false);});
    return ()=>controller.abort();
  },[workspace,tab,submitted]);
  useEffect(()=>{
    if(!workspace||(!root&&!fileGraphActive)){setBusy(false);return;}
    const controller=new AbortController();setBusy(true);setFlowError("");
    const recipe:ViewRecipe={snapshotId:workspace.snapshot.id,root,mode,direction,depth,filter:graphFilter,fileGraph:fileGraphActive,fileMode,pathPair,pathDepth,cfgOwner};
    const request=fileGraphActive?api<FileGraph>("/v1/graph/query",controller.signal,{operation:"files",snapshotId:workspace.snapshot.id,mode:fileMode,filter:graphFilter}).then(fileDisplay):pathPair?api<PathResult>("/v1/graph/query",controller.signal,{operation:"path",snapshotId:workspace.snapshot.id,from:pathPair.from.id,to:pathPair.to.id,mode,maxDepth:pathDepth,filter:graphFilter}).then(data=>{
      if(!controller.signal.aborted)setPathStatus(data.status);
      return pathDisplay(data);
    }):cfgOwner?api<CFG>("/v1/symbols/"+encodeURIComponent(cfgOwner.symbol.id)+"/cfg?"+new URLSearchParams({snapshotId:workspace.snapshot.id}),controller.signal).then(data=>{
      if(!controller.signal.aborted)setCfgStatus(String(data.status));
      return cfgDisplay(data,cfgOwner.source);
    }):api<Flow>("/v1/graph/query",controller.signal,{operation:"neighbors",snapshotId:workspace.snapshot.id,roots:[root],mode,direction,depth,filter:graphFilter});
    void request.then(data=>{
      if(!controller.signal.aborted){
        setFlow(data);setSelected(fileGraphActive?data.nodes[0]?.id??null:cfgOwner||pathPair?data.roots[0]??null:root);setSelectedEdge(null);setSourceRequest(null);
        const label=fileGraphActive?"Files · "+fileMode:cfgOwner?"CFG · "+cfgOwner.symbol.name:pathPair?pathPair.from.label+" → "+pathPair.to.label:
          data.nodes.find(n=>n.id===root)?name(data.nodes.find(n=>n.id===root)!):"Flow";
        setNavigation(current=>recordHistory(current,{recipe,label}));
      }
    }).catch(e=>{if(!isAbort(e))setFlowError(fail(e));}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});
    return ()=>controller.abort();
  },[workspace,root,mode,direction,depth,cfgOwner,pathPair,pathDepth,fileGraphActive,fileMode,graphFilter]);
  const positions=arrangement?.flow===visibleFlow?arrangement?.positions:undefined;
  const display=useMemo(()=>visibleFlow?layout(visibleFlow,selected,positions):null,[visibleFlow,selected,positions]);
  const canvasRef=useRef<HTMLDivElement>(null);
  const [viewport,setViewport]=useState<Viewport>({x:0,y:0,zoom:1});
  const bounds=useMemo(()=>{
    if(!visibleFlow?.nodes.length)return null;
    const data=layout(visibleFlow,null,positions).nodes;
    return {minX:Math.min(...data.map(n=>n.position.x)),minY:Math.min(...data.map(n=>n.position.y)),
      maxX:Math.max(...data.map(n=>n.position.x+230)),maxY:Math.max(...data.map(n=>n.position.y+86))};
  },[visibleFlow,positions]);
  useLayoutEffect(()=>{
    const canvas=canvasRef.current;if(!canvas||!bounds)return;
    const fit=()=>{
      const w=canvas.clientWidth,h=canvas.clientHeight,width=bounds.maxX-bounds.minX,height=bounds.maxY-bounds.minY;
      if(!w||!h||!width||!height)return;
      const zoom=Math.max(0.05,Math.min(1,(w-44)/width,(h-44)/height));
      setViewport({zoom,x:(w-width*zoom)/2-bounds.minX*zoom,y:(h-height*zoom)/2-bounds.minY*zoom});
    };
    const observer=new ResizeObserver(fit);observer.observe(canvas);fit();return ()=>observer.disconnect();
  },[bounds,workspace]);
  const detail=visibleFlow?.nodes.find(n=>n.id===selected);
  const related=visibleFlow?.edges.filter(e=>e.fromId===selected||e.toId===selected)??[];
  const chooseNode=(id:string)=>{setSelected(id);setSelectedEdge(null);setSourceRequest(null);};
  const changeGrouping=(next:GroupMode)=>{setGroupMode(next);setSelected(null);setSelectedEdge(null);setSourceRequest(null);};
  const chooseEdge=(id:string)=>{setSelectedEdge(id);setSelected(null);setSourceRequest(null);};
  const edge=visibleFlow?.edges.find(e=>e.id===selectedEdge);
  const restoreRecipe=(recipe:ViewRecipe)=>{
    if(recipe.snapshotId!==workspace?.snapshot.id)return;
    setFlow(null);setSelected(null);setSelectedEdge(null);setSourceRequest(null);setFlowError("");setCfgStatus("");setPathStatus("");
    setRoot(recipe.root);setMode(recipe.mode);setDirection(recipe.direction);setDepth(recipe.depth);setGraphFilter({...recipe.filter});
    setFileGraphActive(recipe.fileGraph);setFileMode(recipe.fileMode);setPathPair(recipe.pathPair);setPathStart(recipe.pathPair?.from??null);
    setPathDepth(recipe.pathDepth);setCfgOwner(recipe.cfgOwner);setGroupMode("none");
  };
  const currentRecipe=navigation.items[navigation.index]?.recipe;
  const canSave=!!flow&&!busy&&!flowError&&currentRecipe?.snapshotId===workspace?.snapshot.id;
  useEffect(()=>{
    if(!workspace?.capabilities?.savedViews)return;
    const controller=new AbortController();
    void api<{items:StoredView[]}>("/v1/views",controller.signal).then(data=>{if(!controller.signal.aborted)setSavedViews(data.items);}).catch(e=>{if(!isAbort(e))setViewError(fail(e));});
    return ()=>controller.abort();
  },[workspace]);
  function viewPayload(){
    if(!canSave||!currentRecipe)return;
    const {pathPair,cfgOwner,...rest}=currentRecipe;
    const name=viewName.trim().slice(0,120)||navigation.items[navigation.index]?.label.slice(0,120)||"Atlas view";
    return {schemaVersion:1,name,...rest,pathPair:pathPair?{from:pathPair.from.id,to:pathPair.to.id}:null,cfgOwnerId:cfgOwner?.symbol.id??null,groupMode};
  }
  function saveView(){
    const payload=viewPayload();if(payload)downloadText("atlas-view.json","application/json",JSON.stringify(payload,null,2));
  }
  async function manageSaved(action:"save"|"open"|"delete",item?:StoredView){
    if(viewBusy)return;
    setViewBusy(true);setViewError("");setSavedNotice("");
    try{
      if(action==="save"){
        const payload=viewPayload();if(!payload)return;
        await api("/v1/views/save",undefined,payload);setSavedNotice("View saved in SQLite.");
      }else if(action==="delete"){
        if(!item)return;
        await api("/v1/views/"+encodeURIComponent(item.id)+"/delete",undefined,{});setSavedNotice("Saved view deleted.");
      }else if(item){
        const result=await api<{name:string;groupMode:GroupMode;recipe:ViewRecipe}>("/v1/views/validate",undefined,item.view);
        if(result.recipe.snapshotId!==workspace?.snapshot.id)throw new Error("Saved view belongs to another snapshot.");
        restoreRecipe(result.recipe);setGroupMode(result.groupMode);setViewName(result.name);
      }
      const data=await api<{items:StoredView[]}>("/v1/views");setSavedViews(data.items);
    }catch(e){setViewError(fail(e));}finally{setViewBusy(false);}

  }
  async function loadView(file:File){
    if(viewBusy)return;
    setViewBusy(true);setViewError("");
    try{
      if(file.size>24*1024)throw new Error("View file exceeds 24 KiB.");
      const value:unknown=JSON.parse(await file.text());
      const result=await api<{name:string;groupMode:GroupMode;recipe:ViewRecipe}>("/v1/views/validate",undefined,value);
      if(result.recipe.snapshotId!==workspace?.snapshot.id)throw new Error("Saved view belongs to another snapshot.");
      restoreRecipe(result.recipe);setGroupMode(result.groupMode);setViewName(result.name);
    }catch(e){setViewError(fail(e));}
    finally{setViewBusy(false);}
  }
  function exportCurrent(format:"json"|"mermaid"|"svg"){
    if(!canSave||!visibleFlow||!display||!workspace)return;
    try{
      const nodes=visibleFlow.nodes.map((n,i)=>({id:n.id,label:name(n),kind:n.group?n.group.mode+" group":"kind" in n.node?n.node.kind:"file",
        path:n.group?n.group.label:n.source?.relativePath??"",line:"span" in n.node&&n.node.span?n.node.span.start.line:null,
        x:display.nodes[i]!.position.x,y:display.nodes[i]!.position.y,
        ...(n.group?{members:n.group.members.map(m=>m.id),internalCount:n.group.internalCount}:{})}));
      const edges=visibleFlow.edges.map(e=>({id:e.id,fromId:e.fromId,toId:e.toId,kind:e.kind,resolution:e.resolution,evidence:e.evidence,
        ...(e.candidateGroupId?{candidateGroupId:e.candidateGroupId}:{}),...(typeof e.attributes.occurrences==="number"?{occurrences:e.attributes.occurrences}:{}),
        ...(typeof e.attributes.evidenceCount==="number"?{evidenceCount:e.attributes.evidenceCount}:{})}));
      exportDiagram(format,{snapshotId:workspace.snapshot.id,status:workspace.snapshot.status,grouping:cfgOwner||pathPair?"none":groupMode,
        truncated:visibleFlow.truncated,truncationReason:visibleFlow.truncationReason,nodes,edges});
      setViewError("");
    }catch(e){setViewError(fail(e));}
  }
  const navigate=(index:number)=>{
    const entry=navigation.items[index];
    if(!entry||entry.recipe.snapshotId!==workspace?.snapshot.id||index===navigation.index)return;
    setNavigation(current=>({...current,index}));restoreRecipe(entry.recipe);
  };
  const resetSpecial=()=>{setFileGraphActive(false);setCfgOwner(null);setCfgStatus("");setPathPair(null);setPathStatus("");};
  const open=(id:string)=>{if(id!==root||cfgOwner||pathPair||fileGraphActive)setFlow(null);resetSpecial();setRoot(id);chooseNode(id);};
  const pathEndpoint=():PathEndpoint|null=>detail&&"qualifiedName" in detail.node&&detail.source?
    {id:detail.id,label:detail.node.qualifiedName,path:detail.source.relativePath}:null;
  const markStart=()=>{const endpoint=pathEndpoint();if(endpoint)setPathStart(endpoint);};
  const findPath=()=>{
    const endpoint=pathEndpoint();if(!endpoint||!pathStart)return;
    setFlow(null);resetSpecial();setPathPair({from:pathStart,to:endpoint});setSelected(null);setSelectedEdge(null);setSourceRequest(null);
  };
  const applyGraphFilter=(next:GraphFilter)=>{setFlow(null);setSelected(null);setSelectedEdge(null);setSourceRequest(null);setPathStatus("");setGraphFilter({...next});};
  const activeFilter=graphFilter.resolutions!==undefined||graphFilter.languages!==undefined||!!graphFilter.pathPrefix||graphFilter.includeTests===false||graphFilter.includeBoundaries===false;
  const openFileGraph=()=>{setFlow(null);resetSpecial();setFileGraphActive(true);setSelected(null);setSelectedEdge(null);setSourceRequest(null);};
  const closePath=()=>{setFlow(null);resetSpecial();setSelected(null);setSelectedEdge(null);setSourceRequest(null);};
  const openCfg=()=>{
    if(!detail?.source||!("qualifiedName" in detail.node))return;
    setFlow(null);resetSpecial();setSelected(null);setSelectedEdge(null);setSourceRequest(null);
    setCfgOwner({symbol:detail.node,source:detail.source});
  };
  const closeCfg=()=>{setFlow(null);setCfgStatus("");setCfgOwner(null);setSelected(null);setSelectedEdge(null);setSourceRequest(null);};
  const viewFile=(source:Graph["sources"][number])=>{
    setSelected(null);setSelectedEdge(null);
    setSourceRequest({fileId:source.fileId,hash:source.contentHash,span:{start:{line:1,column:1},end:{line:1,column:1}}});
  };
  function submit(e:FormEvent){e.preventDefault();if(query.trim()){setSubmitted(query.trim());setTab("search");}}
  if(error)return <main className="welcome"><div className="logo">A</div><h1>Local session unavailable</h1><p>{error}</p><p>Run <code>codeflow open &lt;path&gt;</code> again and open its new session URL.</p></main>;
  if(!workspace)return <main className="welcome" aria-busy="true"><div className="logo">A</div><h1>Opening workspace</h1><p>Connecting to the local graph engine…</p></main>;
  return <div className="shell">
    <nav className="skip-nav" aria-label="Skip to section"><a href="#workspace-nav">Skip to workspace navigator</a><a href="#graph-main">Skip to graph</a><a href="#graph-text" onClick={()=>{const details=document.getElementById("graph-text");if(details instanceof HTMLDetailsElement)details.open=true;}}>Skip to graph text alternative</a><a href="#graph-inspector">Skip to inspector</a></nav><header className="topbar"><div className="brand"><span className="logo">A</span><span><strong>CodeFlow Atlas</strong><small>LOCAL WORKSPACE</small></span></div>
      <div className="workspace-title"><span>{workspace.name}</span><small>Snapshot {workspace.snapshot.id.slice(-8)}</small></div>
      <div className="top-right">{canReindex&&<button disabled={jobPending||jobActive} onClick={()=>void jobRequest(false)}>Reindex</button>}<span className={"status "+workspace.snapshot.status}><i/>{workspace.snapshot.status}</span><button disabled={prefBusy} onClick={()=>void updatePreferences({theme:theme==="dark"?"light":"dark",defaultDepth})} aria-label="Toggle color theme">{theme==="dark"?"Light mode":"Dark mode"}</button></div>
    </header>
    {prefError&&<div className="notice" role="alert">Preferences: {prefError}</div>}
    {canReindex&&(job||jobError)&&<div className="job-banner">
      <div role="status" aria-live="polite"><strong>{job?.status==="running"?"Indexing workspace":job?.status==="cancelling"?"Cancelling indexing":job?.status==="cancelled"?"Indexing cancelled":job?.status==="failed"?"Indexing failed":job?.status==="completed"?"Indexing completed":"Indexing status"}</strong>
      <span>{job?.status==="running"?"Previous snapshot remains available.":job?.status==="cancelling"?"Result will be discarded when the worker finishes.":job?.status==="cancelled"?"Previous snapshot retained.":job?.status==="failed"?job.error:job?.status==="completed"?(job.resultSnapshotId===snapshotId?"Current snapshot is up to date.":"Loading new snapshot…"):""}</span></div>
        {job&&<IndexPhases job={job}/>}
      {job?.status==="running"&&<button disabled={jobPending} onClick={()=>void jobRequest(true)}>Cancel indexing</button>}
      {job?.failure&&<button onClick={()=>setTab("diagnostics")}>View failure diagnostics</button>}{jobError&&<p role="alert" className="notice">{jobError}</p>}
    </div>}
    <div className="columns">
      <aside id="workspace-nav" tabIndex={-1} className="sidebar" aria-label="Workspace navigator">
        <div className="section-label">EXPLORE</div><details className="preferences"><summary>Preferences</summary><label>Default graph depth <select aria-label="Default graph depth" disabled={prefBusy} value={defaultDepth} onChange={e=>void updatePreferences({theme,defaultDepth:Number(e.target.value)})}>{[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label><p className="muted">Applied when opening a new session. {workspace.capabilities?.preferences?"Stored locally for this workspace.":"Session only; use --cache to persist."}</p></details><button className="file-graph-button" aria-pressed={tab==="diagnostics"} onClick={()=>setTab("diagnostics")}>Diagnostics</button><button className="file-graph-button" onClick={openFileGraph} disabled={fileGraphActive}>File graph</button>
        <form className="search" onSubmit={submit}><label htmlFor="search">Search symbols</label><div><input id="search" placeholder="Route, function, file…" value={query} onChange={e=>setQuery(e.target.value)} maxLength={256}/><button type="submit">Go</button></div></form>
        <div className="tabs" role="group" aria-label="Navigator view"><button aria-pressed={tab==="files"} className={tab==="files"?"active":""} onClick={()=>setTab("files")}>Files</button><button aria-pressed={tab==="entries"} className={tab==="entries"?"active":""} onClick={()=>setTab("entries")}>Entries</button><button aria-pressed={tab==="search"} className={tab==="search"?"active":""} disabled={!submitted} onClick={()=>setTab("search")}>Search</button></div>
        {tab==="diagnostics"?<DiagnosticsPanel key={workspace.snapshot.id} workspace={workspace} job={job}/>:tab==="files"?<FileNavigator key={workspace.snapshot.id} snapshotId={workspace.snapshot.id} root={root} onOpen={open} onView={viewFile}/>:<>
        <div className="result-count">{listBusy?"Loading…":(results?.total??0)+" results"} {results?.cursor?" · first 50":""}</div>
        {listError&&<p role="alert" className="notice">{listError}</p>}
        <div className="result-list">{results?.items.map(item=><button key={item.symbol.id} className={"result "+(root===item.symbol.id?"active":"")} onClick={()=>open(item.symbol.id)}><span className="kind">{String(item.symbol.attributes.framework??item.symbol.kind)}</span><strong>{item.symbol.name}</strong><small>{item.source.relativePath}:{item.symbol.span.start.line}</small></button>)}
          {!listBusy&&!results?.items.length&&<p className="muted empty-list">{tab==="entries"?"No framework entries found. Browse Files or search for a symbol.":"No matching symbols."}</p>}</div></>}
      </aside>
      <main id="graph-main" tabIndex={-1} className="main" aria-label="Graph explorer">
        <div className="toolbar"><div><div className="section-label">GRAPH EXPLORER</div><h1>{fileGraphActive?"File dependency graph":pathPair?"Path explorer":cfgOwner?"CFG · "+cfgOwner.symbol.name:flow?.nodes.length?name(flow.nodes.find(n=>n.id===flow.roots[0])??flow.nodes[0]!):"Select a starting point"}</h1></div>{fileGraphActive?<div className="filters"><label>Mode<select aria-label="Mode" value={fileMode} onChange={e=>{setFlow(null);setFileMode(e.target.value as QueryMode);}}><option value="dependencies">Dependencies</option><option value="calls">Calls</option><option value="integrations">Integrations</option></select></label><button onClick={closePath}>Back to flow</button></div>:pathPair?<div className="filters"><label>Mode<select aria-label="Mode" value={mode} onChange={e=>{setFlow(null);setPathStatus("");setMode(e.target.value as QueryMode);}}><option value="calls">Calls</option><option value="dependencies">Dependencies</option><option value="integrations">Integrations</option></select></label><label>Max depth<select aria-label="Max depth" value={pathDepth} onChange={e=>{setFlow(null);setPathStatus("");setPathDepth(Number(e.target.value));}}>{[1,2,5,10,20,50,100].map(n=><option key={n} value={n}>{n}</option>)}</select></label><button onClick={closePath}>Back to flow</button></div>:cfgOwner?<div className="filters"><span className="kind">CFG {cfgStatus||"loading"}</span><button onClick={closeCfg}>Back to flow</button></div>:<div className="filters">
          <label>Mode<select aria-label="Mode" value={mode} onChange={e=>setMode(e.target.value as QueryMode)}><option value="calls">Calls</option><option value="dependencies">Dependencies</option><option value="integrations">Integrations</option></select></label>
          <label>Direction<select aria-label="Direction" value={direction} onChange={e=>setDirection(e.target.value as Direction)}><option value="out">Outgoing</option><option value="in">Incoming</option><option value="both">Both</option></select></label>
          <label>Depth<select aria-label="Depth" value={depth} onChange={e=>setDepth(Number(e.target.value))}>{[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label></div>}</div>
        <div className="history-strip"><button aria-label="Previous graph" disabled={busy||navigation.index<=0} onClick={()=>navigate(navigation.index-1)}>← Back</button><button aria-label="Next graph" disabled={busy||navigation.index>=navigation.items.length-1} onClick={()=>navigate(navigation.index+1)}>Forward →</button><label>History <select aria-label="Graph history" disabled={busy||!navigation.items.length} value={navigation.index} onChange={e=>navigate(Number(e.target.value))}>{!navigation.items.length&&<option value={-1}>No views yet</option>}{navigation.items.map((item,i)=><option key={i} value={i}>{i+1}. {item.label.slice(0,100)}</option>)}</select></label></div>
        <details className="view-tools"><summary>Saved views &amp; export</summary><div className="view-tools-row"><label>View name <input value={viewName} maxLength={120} placeholder="Optional name" onChange={e=>setViewName(e.target.value)}/></label><button disabled={!canSave} onClick={saveView}>Save view file</button><button disabled={viewBusy||busy} onClick={()=>viewInput.current?.click()}>Open view file</button><input ref={viewInput} type="file" accept=".json,application/json" aria-label="Saved view file" hidden onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void loadView(file);}}/><button disabled={!canSave} onClick={()=>exportCurrent("json")}>Export JSON</button><button disabled={!canSave} onClick={()=>exportCurrent("mermaid")}>Export Mermaid</button><button disabled={!canSave} onClick={()=>exportCurrent("svg")}>Export SVG</button></div>{workspace.capabilities?.savedViews?<section className="saved-library"><button disabled={!canSave||viewBusy} onClick={()=>void manageSaved("save")}>Save in SQLite</button>{savedNotice&&<p role="status">{savedNotice}</p>}{savedViews.map(item=><div key={item.id} className="saved-row"><span>{item.view.name}{item.view.snapshotId!==workspace.snapshot.id?" (stale)":""}</span><button disabled={busy||viewBusy||item.view.snapshotId!==workspace.snapshot.id} onClick={()=>void manageSaved("open",item)}>Open</button><button disabled={viewBusy} aria-label={"Delete saved view "+item.view.name} onClick={()=>void manageSaved("delete",item)}>Delete</button></div>)}</section>:<p className="muted">To keep a local SQLite library, open with --cache &lt;directory&gt;.</p>}<p className="muted">View files reopen only in the same snapshot. Diagram exports include paths, labels and provenance; keep them private.</p>{viewError&&<p role="alert" className="notice">{viewError}</p>}</details>
        {!cfgOwner&&<div className="filter-strip">{!pathPair&&<label>Group by <select aria-label="Group by" value={groupMode} onChange={e=>changeGrouping(e.target.value as GroupMode)}><option value="none">None</option><option value="file">File</option><option value="directory">Directory</option></select></label>}<button aria-expanded={filterOpen} onClick={()=>setFilterOpen(!filterOpen)}>Graph filters{activeFilter?" · active":""}</button>{activeFilter&&<button onClick={()=>applyGraphFilter(emptyFilter)}>Clear filters</button>}</div>}
        {!cfgOwner&&filterOpen&&<GraphFilters key={JSON.stringify(graphFilter)} value={graphFilter} onApply={applyGraphFilter}/>}
        {(pathStart||pathPair)&&<div className="path-bar"><div><span className="kind">PATH START</span><strong title={(pathPair?.from??pathStart)?.path}>{(pathPair?.from??pathStart)?.label}</strong></div>{pathPair?<><span aria-hidden="true">→</span><div><span className="kind">DESTINATION</span><strong title={pathPair.to.path}>{pathPair.to.label}</strong></div></>:<p className="muted">Select a destination symbol, then choose Find path.</p>}<button onClick={()=>{setPathStart(null);if(pathPair)closePath();}}>Clear path</button></div>}
        <div className="canvas" ref={canvasRef} aria-busy={busy}>
          {busy&&<span className="canvas-notice">Updating graph…</span>}{flowError&&<span className="canvas-notice error" role="alert">{flowError}</span>}
          {display&&visibleFlow?.nodes.length?<ReactFlow key={visibleFlow.roots.join(",")+groupMode+(fileGraphActive?"files"+fileMode:pathPair?pathPair.from.id+pathPair.to.id+mode+pathDepth:cfgOwner?.symbol.id??mode+direction+depth)} nodes={display.nodes} edges={display.edges} onNodeClick={(_,n)=>chooseNode(n.id)} onEdgeClick={(_,e)=>chooseEdge(e.id)} viewport={viewport} onViewportChange={setViewport} minZoom={0.05} maxZoom={2.5} nodesDraggable={false} nodesConnectable={false} elementsSelectable className={theme}><Background gap={22}/><Controls showInteractive={false}/><MiniMap pannable zoomable style={{width:140,height:88}}/></ReactFlow>:<div className="empty-canvas"><span>⌘</span><h2>{fileGraphActive?(busy?"Loading linked files…":"No linked files in this mode"):pathPair?(busy||!pathStatus?"Finding path…":pathStatus==="truncated"?"Search budget reached":"No path within depth"):cfgOwner?"No control flow available":"Explore your code"}</h2><p>{fileGraphActive?"Only files connected by indexed cross-file relations are shown. All indexed files remain available in Files.":pathPair?(pathStatus==="truncated"?"The bounded search was incomplete. No absence of a path is implied.":pathStatus==="not_found_within_depth"?"No directed path was found within the selected mode and maximum depth. Static analysis can miss dynamic relations.":"Looking for a directed static path."):cfgOwner?"The analyzer did not produce a CFG for this symbol.":"Browse Files, choose an entry or search for a symbol to build a bounded flow."}</p></div>}
        </div>
        <div className="graph-footer" role="status" aria-live="polite" aria-atomic="true"><span>{fileGraphActive?"Linked files · ":pathPair&&pathStatus==="found"?"Path found · ":""}{flow?flow.nodes.length+" nodes · "+flow.edges.length+" edges":"No graph selected"}</span><span>{groupMode!=="none"&&!cfgOwner&&!pathPair&&visibleFlow?"Grouped: "+visibleFlow.nodes.length+" nodes · "+visibleFlow.edges.length+" links · ":""}{flow?layoutStatus+" · ":""}{flow?.truncated?"Truncated: "+flow.truncationReason:"Static analysis · not a runtime trace"}</span></div>
        <details className="node-list" id="graph-text" tabIndex={-1}><summary>Text alternative - graph nodes and relations</summary>
          <p className="muted">Select a node or relation to inspect details and evidence. The inspector follows this section.</p>
          {!visibleFlow?.nodes.length&&<p>No graph nodes available.</p>}
          {visibleFlow?.nodes.length? <><h3>Nodes ({visibleFlow.nodes.length})</h3>{visibleFlow.nodes.map(n=><button key={n.id} aria-pressed={selected===n.id} onClick={()=>chooseNode(n.id)}>{name(n)} · {n.group?n.group.members.length+" members":n.source?.relativePath??"Boundary"}</button>)}</>:null}
          {visibleFlow?.edges.length? <><h3>Relations ({visibleFlow.edges.length})</h3>{visibleFlow.edges.map(e=>{
            const from=visibleFlow.nodes.find(n=>n.id===e.fromId),to=visibleFlow.nodes.find(n=>n.id===e.toId);
            return <button key={e.id} aria-pressed={selectedEdge===e.id} onClick={()=>chooseEdge(e.id)}>{from?name(from):e.fromId} → {to?name(to):e.toId} · {e.kind} · {e.resolution}</button>;
          })}</>:null}
          <a href="#graph-inspector">Go to inspector</a>
        </details>
      </main>
      <aside id="graph-inspector" tabIndex={-1} className="inspector" aria-label="Inspector"><div className="section-label">INSPECTOR</div>{detail?.group?<><span className="kind">{detail.group.mode} group</span><h2>{detail.group.label}</h2><p className="muted">{detail.group.members.length} indexed members · {detail.group.internalCount} internal relations (collapsed)</p><p className="muted">Display aggregation only. No new semantic relations are inferred.</p><button onClick={()=>changeGrouping("none")}>Ungroup</button><div className="section-label separated">MEMBERS</div>{detail.group.members.map(n=><button className="relation" key={n.id} onClick={()=>{changeGrouping("none");chooseNode(n.id);}}>{name(n)}<small>{n.source?.relativePath}</small></button>)}<div className="section-label separated">AGGREGATED RELATIONS</div>{related.map(e=><button className="relation" key={e.id} onClick={()=>chooseEdge(e.id)}>{e.kind} · {e.resolution}<small>{e.attributes.occurrences as number} occurrences</small></button>)}</>:detail?<><span className="kind">{"kind" in detail.node?detail.node.kind:"file"}</span><h2>{name(detail)}</h2><p className="path-text">{detail.source?.relativePath??"External or unresolved boundary"}{"span" in detail.node&&detail.node.span?":"+detail.node.span.start.line:""}</p>
        {"name" in detail.node&&<button className="primary" onClick={()=>open(detail.id)}>Explore from here</button>}
        {"qualifiedName" in detail.node&&["complete","partial","unavailable"].includes(String(detail.node.attributes.cfgStatus))&&<button onClick={openCfg}>View control flow (CFG)</button>}
        {"qualifiedName" in detail.node&&!cfgOwner&&!pathPair&&<div className="path-actions"><button onClick={markStart}>Set path start</button>{pathStart&&<button onClick={findPath}>Find path to this symbol</button>}</div>}
        {"ownerSymbolId" in detail.node&&<p className="muted">Local control-flow block; not a runtime trace.</p>}
        {"relativePath" in detail.node&&detail.source&&<><p className="muted">Indexed file · {detail.source.language}</p><button onClick={()=>{if(detail.source)viewFile(detail.source);}}>View file source</button></>}
        {"reason" in detail.node&&<p className="notice">{detail.node.reason}</p>}
        {detail.source&&"span" in detail.node&&detail.node.span&&<button onClick={()=>{if(detail.source&&"span" in detail.node&&detail.node.span)setSourceRequest({fileId:detail.source.fileId,span:detail.node.span,hash:detail.source.contentHash});}}>View code</button>}
        <div className="section-label separated">RELATIONS · {related.length}</div><div className="relation-list">{related.map(e=><button key={e.id} className="relation" onClick={()=>chooseEdge(e.id)}><strong>{e.kind}</strong><span className="kind">{e.resolution}</span><small>{name(visibleFlow!.nodes.find(n=>n.id===(e.fromId===detail.id?e.toId:e.fromId))!)}</small></button>)}</div>
        </>:edge?<><span className="kind">{edge.resolution}</span><h2>{edge.kind}</h2>{typeof edge.attributes.occurrences==="number"&&<p className="muted">{edge.attributes.occurrences} {edge.attributes.viewAggregate?"grouped occurrences":"indexed cross-file occurrences"}</p>}<p className="muted">{edge.resolution==="resolved"?"Statically resolved relation":"Candidate or boundary; runtime execution not proven"}</p>
          <div className="section-label separated">EVIDENCE · {typeof edge.attributes.evidenceCount==="number"?edge.attributes.evidenceCount:edge.evidence.length}</div>
          {edge.evidence.slice(0,50).map((ev,i)=><div className="evidence" key={i}><strong>{ev.ruleId} · {ev.adapterVersion}</strong><p>{ev.rationale}</p><small>Line {ev.span.start.line}:{ev.span.start.column}</small><button onClick={()=>setSourceRequest({fileId:ev.fileId,span:ev.span,hash:ev.sourceHash})}>View evidence {i+1}</button></div>)}
          {(typeof edge.attributes.evidenceCount==="number"?edge.attributes.evidenceCount:edge.evidence.length)>50&&<p className="muted">Showing first 50 evidence sites.</p>}</>:sourceRequest?null:<p className="muted">Select a node, edge or file to inspect its context.</p>}
        {sourceRequest&&<SourcePreview key={sourceRequest.fileId+":"+sourceRequest.span.start.line+":"+sourceRequest.span.start.column+":"+sourceRequest.hash} request={sourceRequest} snapshotId={workspace.snapshot.id}/>}</aside>
    </div>
    <footer className="bottom"><span><i className="local-dot"/> Local only · no telemetry</span><span>{workspace.snapshot.coverage.parsed}/{workspace.snapshot.coverage.eligible} files parsed · {workspace.counts.symbols} symbols · {workspace.counts.entries} entries</span></footer>
  </div>;
}
createRoot(document.getElementById("root")!).render(<App/>);
