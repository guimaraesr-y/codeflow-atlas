import Fastify from "fastify";
import {randomBytes,timingSafeEqual} from "node:crypto";
import {readFileSync,readdirSync,lstatSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {Graph,EdgeKind,Resolution,PortableView,WorkspacePreferences,IndexProgress,type IndexPartition,type StoredView,type Source} from "@codeflow/contracts";
import {GraphQuery,QueryError} from "@codeflow/query";
import {z} from "zod";

const id=z.string().min(1).max(512),text=z.string().min(1).max(256);
const language=z.enum(["javascript","typescript","python"]);
const mode=z.enum(["calls","dependencies","integrations"]);
const filter=z.strictObject({edgeKinds:z.array(EdgeKind).max(30).optional(),resolutions:z.array(Resolution).max(5).optional(),
  languages:z.array(language).max(3).optional(),pathPrefix:z.string().max(4096).optional(),includeTests:z.boolean().optional(),includeBoundaries:z.boolean().optional()});
const budget=z.strictObject({maxNodes:z.number().int().min(1).max(1000).optional(),maxEdges:z.number().int().min(1).max(5000).optional(),maxScanned:z.number().int().min(1).max(1000000).optional()});
const graphRequest=z.discriminatedUnion("operation",[
  z.strictObject({operation:z.literal("neighbors"),snapshotId:id,roots:z.array(id).min(1).max(100),direction:z.enum(["out","in","both"]).optional(),depth:z.number().int().min(0).max(100).optional(),mode:mode.optional(),filter:filter.optional(),budget:budget.optional()}),
  z.strictObject({operation:z.literal("path"),snapshotId:id,from:id,to:id,maxDepth:z.number().int().min(0).max(100).optional(),mode:mode.optional(),filter:filter.optional(),budget:budget.optional()}),
  z.strictObject({operation:z.literal("files"),snapshotId:id,mode:mode.optional(),filter:filter.optional(),budget:budget.optional()}),
]);
const search=z.strictObject({q:text,snapshotId:id,limit:z.coerce.number().int().min(1).max(200).optional(),cursor:text.optional(),language:language.optional()});
const entries=z.strictObject({snapshotId:id,framework:text.optional(),entryType:text.optional(),method:text.optional(),query:text.optional(),language:language.optional(),limit:z.coerce.number().int().min(1).max(200).optional(),cursor:text.optional()});
const page=z.strictObject({snapshotId:id,offset:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),limit:z.coerce.number().int().min(1).max(200).optional()});
const diag=z.strictObject({offset:z.coerce.number().int().min(0).optional(),limit:z.coerce.number().int().min(1).max(500).optional(),severity:z.enum(["info","warning","error"]).optional()});
const token=()=>randomBytes(32).toString("hex");
function same(a:unknown,b:string){return typeof a==="string"&&a.length===b.length&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));}
function sessionCookie(raw:string|undefined){const matches=(raw??"").split(";").map(x=>x.trim()).filter(x=>x.startsWith("atlas_session="));return matches.length===1?matches[0]!.slice("atlas_session=".length):undefined;}
class ApiError extends Error{constructor(readonly status:number,readonly code:string,message:string){super(message);}}
function exact<T>(schema:z.ZodType<T>,value:unknown):T{const p=schema.safeParse(value);if(!p.success)throw new ApiError(400,"INVALID_INPUT","Invalid request");return p.data;}
function webBundle(){
  // Only application-owned build output, never files selected by the workspace or HTTP client.
  const dir=fileURLToPath(new URL("../../web/dist/",import.meta.url));
  const assets=new Map<string,{type:string;data:Buffer}>();
  try{
    const root=join(dir,"index.html"),stat=lstatSync(root);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>64*1024)return assets;
    assets.set("/",{type:"text/html; charset=utf-8",data:readFileSync(root)});
    const assetDir=join(dir,"assets");if(lstatSync(assetDir).isSymbolicLink())return new Map();
    let bytes=stat.size;
    for(const entry of readdirSync(assetDir,{withFileTypes:true})){
      if(!entry.isFile()||! /^[A-Za-z0-9_.-]+\.(js|css)$/.test(entry.name))continue;
      const path=join(dir,"assets",entry.name);
      const st=lstatSync(path);bytes+=st.size;if(!st.isFile()||st.isSymbolicLink()||st.size>8*1024*1024||bytes>32*1024*1024||assets.size>128)throw new Error("Application asset limit");
      assets.set("/assets/"+entry.name,{type:entry.name.endsWith(".js")?"text/javascript; charset=utf-8":"text/css; charset=utf-8",data:readFileSync(path)});
    }
    return assets;
  }catch{return new Map<string,{type:string;data:Buffer}>();}
}
function graphState(graphInput:Graph){
  const graph=Graph.parse(graphInput),query=new GraphQuery(graph);
  const symbols=new Map(graph.symbols.map(s=>[s.id,s])),sources=new Map(graph.sources.map(s=>[s.fileId,s]));
  const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
  const fileSymbols=new Map<string,Graph["symbols"]>();
  for(const s of graph.symbols){const list=fileSymbols.get(s.fileId)??[];list.push(s);fileSymbols.set(s.fileId,list);}
  for(const list of fileSymbols.values())list.sort((a,b)=>a.span.start.line-b.span.start.line||a.span.start.column-b.span.start.column||cmp(a.id,b.id));
  const files=[...graph.sources].sort((a,b)=>cmp(a.relativePath,b.relativePath)).map(source=>({source,symbolCount:fileSymbols.get(source.fileId)?.length??0}));
  return {graph,query,symbols,sources,fileSymbols,files};
}
type JobStatus="running"|"cancelling"|"cancelled"|"completed"|"failed";
type DiagnosticItem=Graph["diagnostics"][number]&{relativePath?:string};
function describeDiagnostic(d:Graph["diagnostics"][number],sources:Map<string,Source>):DiagnosticItem{
  const relativePath=d.fileId?sources.get(d.fileId)?.relativePath:undefined;
  return {...d,message:d.message.slice(0,1000),...(relativePath?{relativePath}:{})};
}
type Job={progress?:IndexProgress;failure?:{coverage:Graph["snapshot"]["coverage"];total:number;items:DiagnosticItem[]};id:string;status:JobStatus;startedAt:string;finishedAt?:string;snapshotId:string;resultSnapshotId?:string;error?:string};
export async function startServer(graphInput:Graph,options:{workspaceName:string;port?:number;readSource?:(source:Source)=>string;reindex?:(progress:(event:IndexProgress)=>void,signal:AbortSignal)=>Promise<Graph|{graph:Graph;parts?:IndexPartition[];fingerprint?:string}>;publishReindex?:(graph:Graph,parts?:IndexPartition[],fingerprint?:string)=>Graph;preferences?:{read:()=>WorkspacePreferences;save:(prefs:WorkspacePreferences)=>WorkspacePreferences};views?:{list:()=>StoredView[];save:(view:PortableView)=>StoredView;delete:(id:string)=>boolean}}){
  let {graph,query,symbols,sources,fileSymbols,files}=graphState(graphInput);
  let job:Job|null=null,closing=false,jobAbort:AbortController|null=null,jobDone:Promise<void>|null=null;
  const active=()=>job?.status==="running"||job?.status==="cancelling";
  const paginate=<T>(items:T[],offset=0,limit=50)=>{
    const end=Math.min(items.length,offset+limit);
    return {snapshotId:query.snapshotId,total:items.length,items:items.slice(offset,end),nextOffset:end<items.length?end:null};
  };
  const assets=webBundle();
  const bootstrap=token(),session=token();let consumed=false,origin="";
  const app=Fastify({logger:false,trustProxy:false,bodyLimit:32*1024,requestTimeout:15000,connectionTimeout:15000});
  const snapshot=(value:string)=>{if(value!==query.snapshotId)throw new ApiError(409,"STALE_SNAPSHOT","Snapshot changed");};
  app.addHook("onRequest",async(req,reply)=>{
    reply.header("Cache-Control","no-store").header("X-Content-Type-Options","nosniff").header("Referrer-Policy","no-referrer")
      .header("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
      .header("X-Frame-Options","DENY").header("Cross-Origin-Resource-Policy","same-origin");
    if(!origin||req.headers.host!==origin.slice("http://".length))throw new ApiError(403,"HOST_REJECTED","Invalid host");
    if(req.headers.origin!==undefined&&req.headers.origin!==origin)throw new ApiError(403,"ORIGIN_REJECTED","Invalid origin");
    if(req.headers["sec-fetch-site"]==="cross-site"||req.headers["sec-fetch-site"]==="same-site")throw new ApiError(403,"ORIGIN_REJECTED","Cross-origin requests denied");
    if(req.method!=="GET"&&req.method!=="HEAD"){
      if(req.headers.origin!==origin||req.headers["x-atlas-csrf"]!=="1")throw new ApiError(403,"CSRF_REJECTED","Invalid request origin or CSRF header");
    }
    if((req.url==="/"||assets.has(req.url))&&(req.method==="GET"||req.method==="HEAD"))return;
    if(req.url==="/v1/session"&&req.method==="POST")return;
    if(!same(sessionCookie(req.headers.cookie),session))throw new ApiError(401,"SESSION_REQUIRED","Local session required");
  });
  app.setErrorHandler((err,_req,reply)=>{
    if(err instanceof ApiError)return reply.code(err.status).send({error:{code:err.code,message:err.message}});
    if(err instanceof QueryError)return reply.code(400).send({error:{code:"INVALID_QUERY",message:err.message}});
    const status=err&&typeof err==="object"&&"statusCode" in err&&typeof err.statusCode==="number"?err.statusCode:500; if(status===413)return reply.code(413).send({error:{code:"BODY_LIMIT",message:"Request too large"}});
    if(status>=400&&status<500)return reply.code(status).send({error:{code:"INVALID_REQUEST",message:"Invalid request"}});
    return reply.code(500).send({error:{code:"INTERNAL_ERROR",message:"Local API failed"}});
  });
  app.setNotFoundHandler((_req,reply)=>reply.code(404).send({error:{code:"NOT_FOUND",message:"Unknown endpoint"}}));
  app.get("/",async(_req,reply)=>{
    const index=assets.get("/");
    return index?reply.type(index.type).send(index.data):reply.type("text/html; charset=utf-8").send("<!doctype html><title>CodeFlow Atlas</title><h1>CodeFlow Atlas</h1><p>Web build unavailable. Run the project build.</p>");
  });
  app.get("/assets/:name",async(req,reply)=>{
    const asset=assets.get(req.url);
    if(!asset)throw new ApiError(404,"NOT_FOUND","Unknown application asset");
    return reply.type(asset.type).send(asset.data);
  });
  app.post("/v1/session",async(req,reply)=>{
    const body=exact(z.strictObject({token:z.string().length(64)}),req.body);
    if(consumed||!same(body.token,bootstrap))throw new ApiError(401,"BOOTSTRAP_REJECTED","Invalid or consumed bootstrap");
    consumed=true;
    return reply.header("Set-Cookie","atlas_session="+session+"; HttpOnly; SameSite=Strict; Path=/").send({ok:true});
  });
  app.get("/v1/workspaces/current",async()=>({name:options.workspaceName,snapshot:graph.snapshot,capabilities:{reindex:!!options.reindex,savedViews:!!options.views,preferences:!!options.preferences},counts:{symbols:graph.symbols.length,edges:graph.edges.length,entries:graph.symbols.filter(s=>s.kind==="entry").length}}));
  app.get("/v1/preferences",async()=>{
    if(!options.preferences)throw new ApiError(503,"PREFERENCES_UNAVAILABLE","Preferences require --cache");
    return options.preferences.read();
  });
  app.post("/v1/preferences",async req=>{
    if(!options.preferences)throw new ApiError(503,"PREFERENCES_UNAVAILABLE","Preferences require --cache");
    return options.preferences.save(exact(WorkspacePreferences,req.body));
  });
  app.get("/v1/jobs/current",async()=>({job:job?{...job}:null}));
  app.post("/v1/jobs/reindex",async(req,reply)=>{
    const body=exact(z.strictObject({snapshotId:id}),req.body);snapshot(body.snapshotId);
    if(!options.reindex||closing)throw new ApiError(503,"REINDEX_UNAVAILABLE","Reindex unavailable");
    if(active())throw new ApiError(409,"JOB_ACTIVE","An indexing job is already active");
    const current:Job={id:token(),status:"running",startedAt:new Date().toISOString(),snapshotId:query.snapshotId};
    job=current;
    const abort=new AbortController();jobAbort=abort;
    const phases=["discovery","typescript","python","integrations","validation"] as const;
    jobDone=Promise.resolve().then(()=>options.reindex!(event=>{
      const parsed=IndexProgress.safeParse(event);
      if(!parsed.success||current.status!=="running"||closing)return;
      if(current.progress&&phases.indexOf(parsed.data.phase)<phases.indexOf(current.progress.phase))return;
      current.progress=parsed.data;
    },abort.signal)).then(next=>{
      if(current.status==="cancelling"||closing){current.status="cancelled";return;}
      const candidate=graphState("graph" in next?next.graph:next);
      if(candidate.graph.snapshot.status!=="complete"){
        current.failure={coverage:candidate.graph.snapshot.coverage,total:candidate.graph.diagnostics.length,
          items:candidate.graph.diagnostics.slice(0,50).map(d=>describeDiagnostic(d,candidate.sources))};
        throw new Error("Partial snapshot");
      }
      // Persist only after the cancellation/complete guards. If SQLite fails, keep the old in-memory generation.
      if(options.publishReindex){
        const canonical=options.publishReindex(candidate.graph,"graph" in next?next.parts:undefined,"graph" in next?next.fingerprint:undefined);
        candidate.graph.snapshot.createdAt=canonical.snapshot.createdAt;
      }
      // Publish a fully validated generation atomically, with no await between assignments.
      ({graph,query,symbols,sources,fileSymbols,files}=candidate);
      current.resultSnapshotId=query.snapshotId;current.status="completed";
    }).catch(()=>{
      if(current.status==="cancelling"||closing)current.status="cancelled";
      else{current.status="failed";current.error="Indexing failed or returned a partial snapshot; previous snapshot retained.";}
    }).finally(()=>{current.finishedAt=new Date().toISOString();});
    return reply.code(202).send({job:{...current}});
  });
  app.post("/v1/jobs/:jobId/cancel",async(req,reply)=>{
    const {jobId}=exact(z.strictObject({jobId:id}),req.params);
    exact(z.strictObject({}),req.body);
    if(!job||job.id!==jobId)throw new ApiError(404,"NOT_FOUND","Unknown job");
    if(job.status==="running"){job.status="cancelling";jobAbort?.abort();}
    else if(job.status!=="cancelling")throw new ApiError(409,"JOB_FINISHED","Job already finished");
    return reply.code(202).send({job:{...job}});
  });
  app.get("/v1/files",async req=>{
    const q=exact(page,req.query);snapshot(q.snapshotId);
    return paginate(files,q.offset,q.limit);
  });
  app.get("/v1/files/:fileId/symbols",async req=>{
    const {fileId}=exact(z.strictObject({fileId:id}),req.params),q=exact(page,req.query);snapshot(q.snapshotId);
    if(!sources.has(fileId))throw new ApiError(404,"NOT_FOUND","Unknown indexed file");
    return paginate(fileSymbols.get(fileId)??[],q.offset,q.limit);
  });
  app.get("/v1/search",async req=>{
    const {q,snapshotId,...opts}=exact(search,req.query);snapshot(snapshotId);
    return query.search(q,opts as Parameters<GraphQuery["search"]>[1]);
  });
  app.get("/v1/entries",async req=>{
    const {snapshotId,language:lang,...opts}=exact(entries,req.query);snapshot(snapshotId);
    return query.entries({...opts,...(lang?{filter:{languages:[lang]}}:{})} as Parameters<GraphQuery["entries"]>[0]);
  });
  const validateView=(view:PortableView)=>{
    snapshot(view.snapshotId);
    if(Number(view.fileGraph)+Number(!!view.pathPair)+Number(!!view.cfgOwnerId)>1||(!view.fileGraph&&!view.root))
      throw new ApiError(400,"INVALID_VIEW","Invalid view mode");
    const lookup=(key:string)=>{
      const symbol=symbols.get(key);if(!symbol)throw new ApiError(409,"STALE_VIEW","Saved symbol is unavailable");
      const source=sources.get(symbol.fileId);if(!source)throw new ApiError(409,"STALE_VIEW","Saved source is unavailable");
      return {symbol,source};
    };
    if(view.root)lookup(view.root);
    const endpoint=(key:string)=>{const {symbol,source}=lookup(key);return {id:key,label:symbol.qualifiedName,path:source.relativePath};};
    const pathPair=view.pathPair?{from:endpoint(view.pathPair.from),to:endpoint(view.pathPair.to)}:null;
    const cfgOwner=view.cfgOwnerId?lookup(view.cfgOwnerId):null;
    // Re-run bounded query validation; never trust names, edges or source text from a file.
    const opts={mode:view.mode,filter:view.filter} as Parameters<GraphQuery["neighbors"]>[1];
    if(view.fileGraph)query.fileGraph({mode:view.fileMode,filter:view.filter} as Parameters<GraphQuery["fileGraph"]>[0]);
    else if(pathPair)query.path(pathPair.from.id,pathPair.to.id,{...opts,maxDepth:view.pathDepth});
    else if(cfgOwner)query.cfg(cfgOwner.symbol.id);
    else query.neighbors([view.root!],{...opts,direction:view.direction,depth:view.depth});
    return {name:view.name,groupMode:view.groupMode,recipe:{snapshotId:view.snapshotId,root:view.root,mode:view.mode,direction:view.direction,
      depth:view.depth,filter:view.filter,fileGraph:view.fileGraph,fileMode:view.fileMode,pathPair,pathDepth:view.pathDepth,cfgOwner}};
  };
  app.post("/v1/views/validate",async req=>validateView(exact(PortableView,req.body)));
  app.get("/v1/views",async()=>{
    if(!options.views)throw new ApiError(503,"VIEWS_UNAVAILABLE","Open with --cache to persist saved views");
    return {items:options.views.list()};
  });
  app.post("/v1/views/save",async(req,reply)=>{
    if(!options.views)throw new ApiError(503,"VIEWS_UNAVAILABLE","Open with --cache to persist saved views");
    const view=exact(PortableView,req.body);validateView(view);
    return reply.code(201).send({item:options.views.save(view)});
  });
  app.post("/v1/views/:viewId/delete",async req=>{
    if(!options.views)throw new ApiError(503,"VIEWS_UNAVAILABLE","Open with --cache to persist saved views");
    exact(z.strictObject({}),req.body);
    const {viewId}=exact(z.strictObject({viewId:z.uuid()}),req.params);
    if(!options.views.delete(viewId))throw new ApiError(404,"NOT_FOUND","Unknown saved view");
    return {ok:true};
  });
  app.post("/v1/graph/query",async req=>{
    const body=exact(graphRequest,req.body);snapshot(body.snapshotId);
    if(body.operation==="neighbors"){const {operation,snapshotId,roots,...opts}=body;void operation;void snapshotId;return query.neighbors(roots,opts as Parameters<GraphQuery["neighbors"]>[1]);}
    if(body.operation==="path"){const {operation,snapshotId,from,to,...opts}=body;void operation;void snapshotId;return query.path(from,to,opts as Parameters<GraphQuery["path"]>[2]);}
    const {operation,snapshotId,...opts}=body;void operation;void snapshotId;return query.fileGraph(opts as Parameters<GraphQuery["fileGraph"]>[0]);
  });
  app.get("/v1/snapshots/:id/diagnostics",async req=>{
    snapshot(exact(z.strictObject({id}),req.params).id);
    const result=query.diagnostics(exact(diag,req.query) as Parameters<GraphQuery["diagnostics"]>[0]);
    return {...result,items:result.items.map(d=>describeDiagnostic(d,sources))};
  });
  app.get("/v1/symbols/:id",async req=>{
    const params=exact(z.strictObject({id}),req.params),q=exact(z.strictObject({snapshotId:id}),req.query);snapshot(q.snapshotId);
    const symbol=symbols.get(params.id);if(!symbol)throw new ApiError(404,"NOT_FOUND","Unknown symbol");
    return {snapshotId:query.snapshotId,symbol,source:sources.get(symbol.fileId)};
  });
  app.get("/v1/symbols/:id/cfg",async req=>{
    const params=exact(z.strictObject({id}),req.params),q=exact(z.strictObject({snapshotId:id}),req.query);snapshot(q.snapshotId);return query.cfg(params.id);
  });
  app.get("/v1/source/:fileId",async req=>{
    const {fileId}=exact(z.strictObject({fileId:id}),req.params),q=exact(z.strictObject({snapshotId:id}),req.query);snapshot(q.snapshotId);
    const source=sources.get(fileId);if(!source)throw new ApiError(404,"NOT_FOUND","Unknown indexed file");
    if(!options.readSource)throw new ApiError(503,"SOURCE_UNAVAILABLE","Source reader unavailable");
    try{return {snapshotId:query.snapshotId,source,text:options.readSource(source)};}
    catch{throw new ApiError(409,"STALE_SOURCE","Source changed, unreadable or no longer safe; reindex required");}
  });
  origin=await app.listen({host:"127.0.0.1",port:options.port??0});
  return {origin,launchUrl:origin+"/#bootstrap="+bootstrap,close:async()=>{closing=true;if(job?.status==="running"){job.status="cancelling";jobAbort?.abort();}await app.close();await jobDone;}};
}
