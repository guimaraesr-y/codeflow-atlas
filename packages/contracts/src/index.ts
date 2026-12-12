import { z } from "zod";

export const schemaVersion = 1 as const;
const id = z.string().min(1).max(512);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const relativePath = z.string().min(1).max(4096).refine(
  p => !p.includes("\\") && !p.includes(":") && !p.includes("\0") &&
    p.split("/").every(s => s !== "" && s !== "." && s !== ".."),
  "Expected normalized relative path",
);
export const Language = z.enum(["javascript", "typescript", "python"]);
export const Position = z.strictObject({ line: z.int().positive(), column: z.int().positive() });
export const Span = z.strictObject({ start: Position, end: Position }).refine(
  ({start, end}) => end.line > start.line || (end.line === start.line && end.column >= start.column),
  "Span must be ordered",
);
export const Source = z.strictObject({
  fileId: id, relativePath, language: Language, contentHash: hash,
  encoding: z.string().min(1), size: z.int().nonnegative(),
  parseStatus: z.enum(["parsed", "partial", "failed", "skipped"]),
});
const attrs = z.record(z.string(), z.json());
export const SymbolNode = z.strictObject({
  id, fileId: id, kind: z.enum(["module","class","function","method","constructor","arrow","closure","interface","type","entry"]),
  name: z.string().min(1), qualifiedName: z.string().min(1),
  parentId: id.nullable(), span: Span, signature: z.string().optional(), attributes: attrs,
});
export const Boundary = z.strictObject({
  id, kind: z.enum(["external","unresolved","http","event","store","queue"]),
  label: z.string().min(1), expression: z.string().optional(), contract: attrs.optional(),
  reason: z.string().min(1),
});
export const ControlNode = z.strictObject({
  id, ownerSymbolId: id, kind: z.enum(["entry","exit","branch","loop","call","statement","return","throw","unsupported"]),
  span: Span.nullable(), label: z.string().min(1),
}).refine(n => n.span !== null || n.kind === "entry" || n.kind === "exit", "Only synthetic entry/exit can omit span");
export const Resolution = z.enum(["resolved","inferred","ambiguous","unresolved","external"]);
export const EdgeKind = z.enum(["calls","constructs","awaits","registers","callback_candidate","emits","handles","imports","type_imports","exports","contains","extends","implements","references","http_candidate","event_candidate","reads_store","writes_store","control_next","control_true","control_false","control_exception"]);
export const Evidence = z.strictObject({
  fileId: id, sourceHash: hash, span: Span,
  ruleId: z.string().min(1), adapterVersion: z.string().min(1), rationale: z.string().min(1),
});
export const Edge = z.strictObject({
  id, fromId: id, toId: id, kind: EdgeKind, resolution: Resolution,
  evidence: z.array(Evidence).min(1), candidateGroupId: id.optional(), attributes: attrs,
}).refine(e => e.resolution !== "ambiguous" || e.candidateGroupId !== undefined,
  "Ambiguous edges require a candidate group");
export const Diagnostic = z.strictObject({
  severity: z.enum(["info","warning","error"]), code: z.string().min(1),
  fileId: id.optional(), span: Span.optional(), message: z.string().min(1), recoverable: z.boolean(),
});
export const Snapshot = z.strictObject({
  id, schemaVersion: z.literal(schemaVersion), analyzerVersion: z.string().min(1),
  configHash: hash, manifestHash: hash, commit: z.string().optional(), dirty: z.boolean(),
  createdAt: z.iso.datetime(), status: z.enum(["complete","partial"]),
  coverage: z.strictObject({ eligible: z.int().nonnegative(), parsed: z.int().nonnegative(),
    partial: z.int().nonnegative(), failed: z.int().nonnegative(), skipped: z.int().nonnegative() })
    .refine(c => c.parsed + c.partial + c.failed + c.skipped === c.eligible, "Coverage totals must match"),
});
const viewMode=z.enum(["calls","dependencies","integrations"]);
export const PortableView=z.strictObject({schemaVersion:z.literal(1),name:z.string().trim().min(1).max(120),snapshotId:id,root:id.nullable(),
  mode:viewMode,direction:z.enum(["out","in","both"]),depth:z.number().int().min(1).max(6),
  filter:z.strictObject({resolutions:z.array(Resolution).max(5).optional(),languages:z.array(Language).max(3).optional(),pathPrefix:relativePath.optional(),includeTests:z.boolean().optional(),includeBoundaries:z.boolean().optional()}),
  fileGraph:z.boolean(),fileMode:viewMode,pathPair:z.strictObject({from:id,to:id}).nullable(),pathDepth:z.number().int().min(1).max(100),
  cfgOwnerId:id.nullable(),groupMode:z.enum(["none","file","directory"])}).refine(v=>Number(v.fileGraph)+Number(!!v.pathPair)+Number(!!v.cfgOwnerId)<=1&&(v.fileGraph||v.root!==null),"Invalid view mode");
export type PortableView=z.infer<typeof PortableView>;
export const IndexPhase=z.enum(["discovery","typescript","python","integrations","validation"]);
export type IndexPhase=z.infer<typeof IndexPhase>;
export const IndexProgress=z.strictObject({phase:IndexPhase,files:z.number().int().min(0).max(50000).optional()});
export type IndexProgress=z.infer<typeof IndexProgress>;
// Trusted local worker staging envelope; facts are validated by core on cache reads.
// A prepared result may carry an unchanged partition by its verified digest,
 // rather than copying the entire payload back to the writer process.
const partitionIdentity={language:z.enum(["ts","python"]),key:z.string().regex(/^[0-9a-f]{64}$/)};
export const IndexPartition=z.union([
  z.strictObject({...partitionIdentity,facts:z.unknown()}),
  z.strictObject({...partitionIdentity,retainedDigest:z.string().regex(/^[0-9a-f]{64}$/)})
]);
export type IndexPartition=z.infer<typeof IndexPartition>;
export const WorkspacePreferences=z.strictObject({theme:z.enum(["dark","light"]),defaultDepth:z.number().int().min(1).max(6)});
export type WorkspacePreferences=z.infer<typeof WorkspacePreferences>;
export const defaultPreferences:WorkspacePreferences={theme:"dark",defaultDepth:2};
export type StoredView={id:string;createdAt:string;view:PortableView};
export const SavedView = z.strictObject({
  id, snapshotId: id, roots: z.array(id).min(1), mode: z.enum(["calls","impact","path","control","dependencies","integrations"]),
  filters: attrs, depth: z.int().min(0).max(100), selection: id.nullable(),
  viewport: z.strictObject({ x: z.number(), y: z.number(), zoom: z.number().positive() }), name: z.string().min(1),
});
const GraphShape = z.strictObject({
  snapshot: Snapshot, sources: z.array(Source), symbols: z.array(SymbolNode),
  boundaries: z.array(Boundary), controls: z.array(ControlNode),
  edges: z.array(Edge), diagnostics: z.array(Diagnostic),
});
export type Graph = z.infer<typeof GraphShape>;
// Shared relational checks. Shape validation is still mandatory at all
// external boundaries. The typed merge path combines already parsed records.
function graphRelations(g:Graph,fail:(message:string)=>void){
  const sources=new Map<string,Source>(),symbols=new Map<string,SymbolNode>(),controls=new Map<string,z.infer<typeof ControlNode>>();
  const nodes=new Set<string>(),paths=new Set<string>();
  let duplicate=false,duplicatePath=false;
  const addNode=(id:string)=>{if(nodes.has(id))duplicate=true;nodes.add(id);};
  const counts = { parsed: 0, partial: 0, failed: 0, skipped: 0 };
  for(const s of g.sources){
    addNode(s.fileId);sources.set(s.fileId,s);counts[s.parseStatus]++;
    if(paths.has(s.relativePath))duplicatePath=true;paths.add(s.relativePath);
  }
  for(const s of g.symbols){addNode(s.id);symbols.set(s.id,s);}
  for(const b of g.boundaries)addNode(b.id);
  for(const c of g.controls){addNode(c.id);controls.set(c.id,c);}
  if(duplicatePath)fail("Duplicate source path");
  for (const kind of ["parsed", "partial", "failed", "skipped"] as const) {
    if (counts[kind] !== g.snapshot.coverage[kind]) fail("Source coverage mismatch: " + kind);
  }
  if (g.snapshot.status === "complete" && (counts.partial || counts.failed || counts.skipped)) fail("Complete snapshot contains incomplete sources");

  for (const s of g.symbols) {
    if (!sources.has(s.fileId)) fail("Missing symbol source: " + s.id);
    if (s.parentId !== null && (!symbols.has(s.parentId) || s.parentId === s.id)) fail("Invalid parent: " + s.id);
  }
  const visited = new Set<string>(),chain=new Set<string>();
  for (const s of g.symbols) {
    if(visited.has(s.id))continue;
    let current: SymbolNode | undefined = s;
    while (current && !visited.has(current.id)) {
      if (chain.has(current.id)) { fail("Symbol parent cycle: " + s.id); break; }
      chain.add(current.id);
      current = current.parentId === null ? undefined : symbols.get(current.parentId);
    }
    for (const member of chain) visited.add(member);
    chain.clear();
  }
  const cfgCounts=new Map<string,{entry:number;exit:number}>();
  for(const n of g.controls){
    if(!symbols.has(n.ownerSymbolId))fail("Missing CFG owner: "+n.id);
    const c=cfgCounts.get(n.ownerSymbolId)??{entry:0,exit:0};
    if(n.kind==="entry")c.entry++;
    if(n.kind==="exit")c.exit++;
    cfgCounts.set(n.ownerSymbolId,c);
  }
  for(const [owner,c] of cfgCounts)if(c.entry!==1||c.exit<1)fail("CFG requires one entry and at least one exit: "+owner);
  const edgeIds=new Set<string>();
  for (const e of g.edges) {
    if(nodes.has(e.id)||edgeIds.has(e.id))duplicate=true;
    edgeIds.add(e.id);
    if (!nodes.has(e.fromId) || !nodes.has(e.toId)) fail("Missing edge endpoint: " + e.id);
    for (const v of e.evidence) if (sources.get(v.fileId)?.contentHash !== v.sourceHash) fail("Evidence source mismatch: " + e.id);
    if (e.kind.startsWith("control_")) {
      const a = controls.get(e.fromId), b = controls.get(e.toId);
      if (!a || !b || a.ownerSymbolId !== b.ownerSymbolId) fail("Invalid control edge: " + e.id);
      else{
        if(a.kind==="exit"||b.kind==="entry")fail("Invalid CFG entry/exit direction: "+e.id);
        const owner=symbols.get(a.ownerSymbolId);
        if(e.evidence.some(v=>v.fileId!==owner?.fileId))fail("CFG evidence outside owner file: "+e.id);
      }
    }else if(controls.has(e.fromId)||controls.has(e.toId)){
      fail("Non-control edge references CFG node: "+e.id);
    }
  }
  if(duplicate)fail("Duplicate graph ID");
  for (const d of g.diagnostics) if (d.fileId !== undefined && !sources.has(d.fileId)) fail("Missing diagnostic source");
}
export const Graph=GraphShape.superRefine((g,ctx)=>graphRelations(g,message=>ctx.addIssue({code:"custom",message})));
// Only for compositions of validated records, not a replacement for Graph.parse.
export function assertValidatedGraphRelations(g:Graph):void{
  graphRelations(g,message=>{throw new Error(message);});
}
export type SymbolNode = z.infer<typeof SymbolNode>;
export type Edge = z.infer<typeof Edge>;
export type Source = z.infer<typeof Source>;
export type Diagnostic = z.infer<typeof Diagnostic>;
