import {createHash} from "node:crypto";
import {Graph,EdgeKind,Resolution,type Edge,type SymbolNode} from "@codeflow/contracts";

type Control=Graph["controls"][number];
type Boundary=Graph["boundaries"][number];
type Source=Graph["sources"][number];
type Node=SymbolNode|Control|Boundary|Source;
export type Direction="out"|"in"|"both";
export type QueryMode="calls"|"dependencies"|"integrations";
export type Filter={edgeKinds?:Edge["kind"][];resolutions?:Edge["resolution"][];languages?:Source["language"][];pathPrefix?:string;includeTests?:boolean;includeBoundaries?:boolean};
export type Budget={maxNodes:number;maxEdges:number;maxScanned:number};
const defaults:Budget={maxNodes:200,maxEdges:500,maxScanned:50000};
const callKinds:Edge["kind"][]=["calls","constructs","awaits","callback_candidate","registers","emits","handles","http_candidate","event_candidate"];
const integrationKinds:Edge["kind"][]=["http_candidate","event_candidate","emits","handles","reads_store","writes_store"];
const structuralKinds:Edge["kind"][]=["imports","type_imports","exports","contains","extends","implements","references"];
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export class QueryError extends Error {}
const check=(value:unknown,condition:boolean,message:string)=>{if(!condition)throw new QueryError(message);return value;};
function integer(n:number,min:number,max:number,name:string){check(n,Number.isSafeInteger(n)&&n>=min&&n<=max,"Invalid "+name);return n;}
function budget(options:Partial<Budget>={}):Budget{
  return {maxNodes:integer(options.maxNodes??defaults.maxNodes,1,1000,"maxNodes"),
    maxEdges:integer(options.maxEdges??defaults.maxEdges,1,5000,"maxEdges"),
    maxScanned:integer(options.maxScanned??defaults.maxScanned,1,1000000,"maxScanned")};
}
function normalized(s:string){return s.normalize("NFKC").toLowerCase();}
function testPath(path:string){
  return /(^|\/)(tests?|__tests__|specs?|fixtures)(\/|$)|(?:\.test|\.spec)\.[^.]+$|(^|\/)test_[^/]+\.py$|_test\.py$/.test(path);
}
function validPrefix(path:string){
  return path.length<=4096&&!path.includes("\\")&&!path.includes(":")&&!path.includes("\0")&&!path.startsWith("/")&&
    path.split("/").every(p=>p!==""&&p!==".."&&p!==".");
}
export class GraphQuery {
  readonly snapshotId:string;
  private readonly graph:Graph;
  private readonly nodes=new Map<string,Node>();
  private readonly sources=new Map<string,Source>();
  private readonly symbols=new Map<string,SymbolNode>();
  private readonly controlsByOwner=new Map<string,Control[]>();
  private readonly searchDocs:{symbol:SymbolNode;source:Source;name:string;qualified:string;path:string}[]=[];
  private readonly outgoing=new Map<string,Edge[]>();
  private readonly incoming=new Map<string,Edge[]>();
  constructor(graph:Graph){
    // Parse also copies plain JSON records, so caller mutation cannot change the index.
    this.graph=Graph.parse(graph);
    this.snapshotId=this.graph.snapshot.id;
    for(const s of this.graph.sources){this.sources.set(s.fileId,s);this.nodes.set(s.fileId,s);}
    for(const s of this.graph.symbols){this.symbols.set(s.id,s);this.nodes.set(s.id,s);}
    const paths=new Map(this.graph.sources.map(s=>[s.fileId,normalized(s.relativePath)]));
    for(const symbol of this.graph.symbols){
      this.searchDocs.push({symbol,source:this.sources.get(symbol.fileId)!,name:normalized(symbol.name),
        qualified:normalized(symbol.qualifiedName),path:paths.get(symbol.fileId)!});
    }
    this.searchDocs.sort((a,b)=>cmp(a.symbol.qualifiedName,b.symbol.qualifiedName)||cmp(a.symbol.id,b.symbol.id));
    for(const b of this.graph.boundaries)this.nodes.set(b.id,b);
    for(const c of this.graph.controls){
      this.nodes.set(c.id,c);const list=this.controlsByOwner.get(c.ownerSymbolId)??[];list.push(c);this.controlsByOwner.set(c.ownerSymbolId,list);
    }
    this.graph.edges.sort((a,b)=>cmp(a.id,b.id));
    for(const e of this.graph.edges){
      const out=this.outgoing.get(e.fromId)??[];out.push(e);this.outgoing.set(e.fromId,out);
      const inc=this.incoming.get(e.toId)??[];inc.push(e);this.incoming.set(e.toId,inc);
    }
  }
  private base(){return {snapshotId:this.snapshotId,snapshotStatus:this.graph.snapshot.status};}
  assertSnapshot(expected:string){
    if(expected!==this.snapshotId)throw new QueryError("Snapshot changed; re-run search or index before querying");
  }
  private require(id:string):Node{
    const n=this.nodes.get(id);if(!n)throw new QueryError("Unknown node ID");return n;
  }
  private source(n:Node):Source|undefined{
    if("relativePath" in n)return n;
    if("fileId" in n)return this.sources.get(n.fileId);
    if("ownerSymbolId" in n){const s=this.symbols.get(n.ownerSymbolId);return s&&this.sources.get(s.fileId);}
    return undefined;
  }
  private isBoundary(n:Node):n is Boundary{return "reason" in n;}
  private filter(f:Filter={},mode:QueryMode="calls"){
    const kinds=f.edgeKinds??(mode==="calls"?callKinds:mode==="dependencies"?structuralKinds:integrationKinds);
    if(!Array.isArray(kinds)||kinds.some(k=>!EdgeKind.safeParse(k).success||k.startsWith("control_")))throw new QueryError("Invalid interprocedural edge kind");
    if(f.resolutions!==undefined&&(!Array.isArray(f.resolutions)||f.resolutions.some(r=>!Resolution.safeParse(r).success)))throw new QueryError("Invalid resolution filter");
    if(f.languages!==undefined&&(!Array.isArray(f.languages)||f.languages.some(l=>!["javascript","typescript","python"].includes(l))))throw new QueryError("Invalid language filter");
    if(f.pathPrefix!==undefined&&(typeof f.pathPrefix!=="string"||!validPrefix(f.pathPrefix)))throw new QueryError("Invalid path prefix");
    if(f.includeTests!==undefined&&typeof f.includeTests!=="boolean"||f.includeBoundaries!==undefined&&typeof f.includeBoundaries!=="boolean")throw new QueryError("Invalid boolean filter");
    const edgeSet=new Set(kinds),states=f.resolutions===undefined?undefined:new Set(f.resolutions);
    return {
      node:(n:Node)=>{
        if("ownerSymbolId" in n)return false;
        if(this.isBoundary(n))return f.includeBoundaries!==false;
        const source=this.source(n);
        if(!source)return false;
        if(f.languages&&!f.languages.includes(source.language))return false;
        if(f.pathPrefix&&source.relativePath!==f.pathPrefix&&!source.relativePath.startsWith(f.pathPrefix+"/"))return false;
        return f.includeTests!==false||!testPath(source.relativePath);
      },
      edge:(e:Edge)=>edgeSet.has(e.kind)&&(!states||states.has(e.resolution)),
    };
  }
  private *adjacent(id:string,direction:Direction):Generator<{edge:Edge;other:string}>{
    if(direction!=="in")for(const edge of this.outgoing.get(id)??[])yield {edge,other:edge.toId};
    if(direction!=="out")for(const edge of this.incoming.get(id)??[])if(direction==="in"||edge.fromId!==id)yield {edge,other:edge.fromId};
  }
  search(query:string,options:{limit?:number;cursor?:string;language?:Source["language"]}={}){
    if(typeof query!=="string"||!query.trim()||query.length>256)throw new QueryError("Search requires 1–256 characters");
    const limit=integer(options.limit??50,1,200,"limit");
    if(options.language&&!["javascript","typescript","python"].includes(options.language))throw new QueryError("Invalid language");
    const q=normalized(query.trim()),tokens=q.split(/\s+/);
    const fingerprint=hash(JSON.stringify([this.snapshotId,q,options.language??null]));
    let offset=0;
    if(options.cursor!==undefined){
      if(typeof options.cursor!=="string"||options.cursor.length>256)throw new QueryError("Invalid cursor");
      const [sig,raw,...rest]=options.cursor.split(".");
      if(sig!==fingerprint||rest.length||!raw||!/^\d+$/.test(raw))throw new QueryError("Cursor belongs to another query or snapshot");
      offset=integer(Number(raw),0,this.graph.symbols.length,"cursor");
    }
    // Search documents are already sorted by the stable tie-breaker. Six score
    // buckets avoid sorting and allocating every matching hit on broad queries.
    type Hit={symbol:SymbolNode;source:Source;score:number};
    const buckets:Hit[][]=Array.from({length:6},()=>[]);
    const counts=[0,0,0,0,0,0];
    let total=0;
    for(const {symbol,source,name,qualified,path} of this.searchDocs){
      if(options.language&&options.language!==source.language)continue;
      if(!tokens.every(t=>name.includes(t)||qualified.includes(t)||path.includes(t)))continue;
      const score=name===q?0:qualified===q?1:name.startsWith(q)?2:name.includes(q)?3:qualified.includes(q)?4:5;
      counts[score]=counts[score]!+1;total++;
      const bucket=buckets[score]!;
      if(bucket.length<offset+limit)bucket.push({symbol,source,score});
    }
    if(offset>total)throw new QueryError("Cursor outside result set");
    const end=Math.min(offset+limit,total),items:Hit[]=[];
    let base=0;
    for(let score=0;score<6;score++){
      const count=counts[score]!;
      if(offset<base+count&&end>base)items.push(...buckets[score]!.slice(Math.max(0,offset-base),Math.min(count,end-base)));
      base+=count;
    }
    return structuredClone({...this.base(),total,items,cursor:end<total?fingerprint+"."+end:null});
  }
  neighbors(roots:string[],options:{direction?:Direction;depth?:number;mode?:QueryMode;filter?:Filter;budget?:Partial<Budget>}={}){
    const b=budget(options.budget),depth=integer(options.depth??2,0,100,"depth"),direction=options.direction??"out",mode=options.mode??"calls";
    if(!["out","in","both"].includes(direction)||!["calls","dependencies","integrations"].includes(mode))throw new QueryError("Invalid graph query mode");
    if(!Array.isArray(roots)||!roots.length||roots.length>100||roots.some(r=>typeof r!=="string"))throw new QueryError("Invalid roots");
    roots=[...new Set(roots)];
    if(roots.length>b.maxNodes)throw new QueryError("Root count exceeds budget");
    const f=this.filter(options.filter,mode),distances=new Map<string,number>(),queue:string[]=[],selected=new Map<string,Edge>();
    for(const root of roots){
      const n=this.require(root);
      if(!f.node(n))throw new QueryError("Root excluded by filter");
      distances.set(root,0);queue.push(root);
    }
    let scanned=0,truncationReason:string|null=null;
    outer:for(let i=0;i<queue.length;i++){
      const current=queue[i]!,distance=distances.get(current)!;
      if(distance>=depth)continue;
      for(const {edge,other} of this.adjacent(current,direction)){
        if(++scanned>b.maxScanned){truncationReason="scan_budget";break outer;}
        if(!f.edge(edge)||!f.node(this.require(other))||selected.has(edge.id))continue;
        if(!distances.has(other)&&distances.size>=b.maxNodes){truncationReason="node_budget";break outer;}
        if(selected.size>=b.maxEdges){truncationReason="edge_budget";break outer;}
        if(!distances.has(other)){distances.set(other,distance+1);queue.push(other);}
        selected.set(edge.id,edge);
      }
    }
    return structuredClone({...this.base(),roots,direction,depth,mode,nodes:[...distances].map(([id,distance])=>({id,distance,node:this.require(id),source:this.source(this.require(id))??null})),
      edges:[...selected.values()],scanned:Math.min(scanned,b.maxScanned),truncated:truncationReason!==null,truncationReason});
  }
  path(from:string,to:string,options:{maxDepth?:number;filter?:Filter;budget?:Partial<Budget>;mode?:QueryMode}={}){
    const b=budget(options.budget),maxDepth=integer(options.maxDepth??20,0,100,"maxDepth"),mode=options.mode??"calls";
    if(!["calls","dependencies","integrations"].includes(mode))throw new QueryError("Invalid path mode");
    const f=this.filter(options.filter,mode);
    if(!f.node(this.require(from))||!f.node(this.require(to)))throw new QueryError("Endpoint excluded by filter");
    const prev=new Map<string,{from:string;edge:Edge}>(),distances=new Map<string,number>([[from,0]]),queue=[from];
    let scanned=0,truncationReason:string|null=null,found=from===to;
    outer:for(let i=0;i<queue.length&&!found;i++){
      const current=queue[i]!,d=distances.get(current)!;
      if(d>=maxDepth)continue;
      for(const {edge,other} of this.adjacent(current,"out")){
        if(++scanned>b.maxScanned){truncationReason="scan_budget";break outer;}
        if(!f.edge(edge)||!f.node(this.require(other))||distances.has(other))continue;
        if(distances.size>=b.maxNodes){truncationReason="node_budget";break outer;}
        if(d+1>b.maxEdges){truncationReason="edge_budget";break outer;}
        prev.set(other,{from:current,edge});distances.set(other,d+1);queue.push(other);
        if(other===to){found=true;break outer;}
      }
    }
    const ids:string[]=[],edges:Edge[]=[];
    if(found){let current=to;ids.push(current);while(current!==from){const p=prev.get(current)!;edges.push(p.edge);current=p.from;ids.push(current);}ids.reverse();edges.reverse();}
    return structuredClone({...this.base(),from,to,maxDepth,status:found?"found":truncationReason?"truncated":"not_found_within_depth",
      nodes:ids.map(id=>({id,node:this.require(id),source:this.source(this.require(id))??null})),edges,scanned:Math.min(scanned,b.maxScanned),truncated:truncationReason!==null,truncationReason});
  }
  fileGraph(options:{mode?:QueryMode;filter?:Filter;budget?:Partial<Budget>}={}){
    const mode=options.mode??"dependencies";
    if(!["calls","dependencies","integrations"].includes(mode))throw new QueryError("Invalid graph query mode");
    const b=budget(options.budget),f=this.filter(options.filter,mode);
    const nodes=new Map<string,Source>(),edges:Edge[]=[];
    const groups=new Map<string,{fromFileId:string;toFileId:string;kind:Edge["kind"];resolution:Edge["resolution"];count:number;edgeIds:string[]}>();
    let scanned=0,truncationReason:string|null=null;
    for(const e of this.graph.edges){
      if(++scanned>b.maxScanned){truncationReason="scan_budget";break;}
      if(!f.edge(e))continue;
      const a=this.require(e.fromId),z=this.require(e.toId);
      if(!f.node(a)||!f.node(z))continue;
      const from=this.source(a),to=this.source(z);
      if(!from||!to||from.fileId===to.fileId)continue;
      const extra=Number(!nodes.has(from.fileId))+Number(!nodes.has(to.fileId));
      if(nodes.size+extra>b.maxNodes){truncationReason="node_budget";break;}
      if(edges.length>=b.maxEdges){truncationReason="edge_budget";break;}
      nodes.set(from.fileId,from);nodes.set(to.fileId,to);edges.push(e);
      const key=JSON.stringify([from.fileId,to.fileId,e.kind,e.resolution]);
      let group=groups.get(key);
      if(!group){group={fromFileId:from.fileId,toFileId:to.fileId,kind:e.kind,resolution:e.resolution,count:0,edgeIds:[]};groups.set(key,group);}
      group.count++;group.edgeIds.push(e.id);
    }
    return structuredClone({...this.base(),mode,files:[...nodes.values()],groups:[...groups.values()],edges,
      scanned:Math.min(scanned,b.maxScanned),truncated:truncationReason!==null,truncationReason});
  }
  entries(options:{framework?:string;entryType?:string;method?:string;query?:string;filter?:Filter;limit?:number;cursor?:string}={}){
    for(const value of [options.framework,options.entryType,options.method,options.query])
      if(value!==undefined&&(typeof value!=="string"||!value.trim()||value.length>256))throw new QueryError("Invalid entry filter");
    const limit=integer(options.limit??50,1,200,"limit");
    const f=this.filter(options.filter);
    const query=options.query?normalized(options.query.trim()):undefined;
    const fingerprint=hash(JSON.stringify([this.snapshotId,"entries",options.framework??null,options.entryType??null,options.method??null,query??null,
      options.filter?.languages??null,options.filter?.pathPrefix??null,options.filter?.includeTests??null]));
    let offset=0;
    if(options.cursor!==undefined){
      if(typeof options.cursor!=="string"||options.cursor.length>256)throw new QueryError("Invalid cursor");
      const [sig,raw,...rest]=options.cursor.split(".");
      if(sig!==fingerprint||rest.length||!raw||!/^\d+$/.test(raw))throw new QueryError("Cursor belongs to another entry query or snapshot");
      offset=integer(Number(raw),0,this.graph.symbols.length,"cursor");
    }
    const hits=this.graph.symbols.filter(s=>{
      if(s.kind!=="entry"||!f.node(s))return false;
      const a=s.attributes,source=this.sources.get(s.fileId)!;
      if(options.framework&&a.framework!==options.framework)return false;
      if(options.entryType&&a.entryType!==options.entryType)return false;
      if(options.method&&a.method!==options.method)return false;
      return !query||normalized(s.name+" "+source.relativePath+" "+s.qualifiedName).includes(query);
    }).sort((a,b)=>cmp(a.name,b.name)||cmp(this.sources.get(a.fileId)!.relativePath,this.sources.get(b.fileId)!.relativePath)||cmp(a.id,b.id));
    if(offset>hits.length)throw new QueryError("Cursor outside result set");
    const end=Math.min(offset+limit,hits.length);
    const items=hits.slice(offset,end).map(symbol=>{
      const edges=(this.outgoing.get(symbol.id)??[]).filter(e=>e.kind==="handles");
      return {symbol,source:this.sources.get(symbol.fileId)!,handlerCount:edges.length,unresolvedHandlers:edges.filter(e=>e.resolution==="unresolved").length};
    });
    return structuredClone({...this.base(),total:hits.length,items,cursor:end<hits.length?fingerprint+"."+end:null});
  }
  cfg(symbolId:string){
    const owner=this.symbols.get(symbolId);if(!owner)throw new QueryError("Unknown symbol ID");
    const nodes=this.controlsByOwner.get(symbolId)??[];
    const edges=nodes.flatMap(n=>(this.outgoing.get(n.id)??[]).filter(e=>e.kind.startsWith("control_")));
    return structuredClone({...this.base(),owner,status:owner.attributes.cfgStatus??"unavailable",nodes,edges});
  }
  diagnostics(options:{severity?:Graph["diagnostics"][number]["severity"];offset?:number;limit?:number}={}){
    const {severity}=options;
    if(severity&&!["info","warning","error"].includes(severity))throw new QueryError("Invalid severity");
    const all=this.graph.diagnostics.filter(d=>!severity||d.severity===severity);
    const offset=integer(options.offset??0,0,all.length,"offset"),limit=integer(options.limit??100,1,500,"limit");
    return structuredClone({...this.base(),total:all.length,items:all.slice(offset,offset+limit),nextOffset:offset+limit<all.length?offset+limit:null});
  }
}
