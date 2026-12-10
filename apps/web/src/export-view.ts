import type {Graph} from "@codeflow/contracts";
type DiagramNode={id:string;label:string;kind:string;path:string;line:number|null;x:number;y:number;members?:string[];internalCount?:number};
type DiagramEdge=Pick<Graph["edges"][number],"id"|"fromId"|"toId"|"kind"|"resolution"|"evidence">&{candidateGroupId?:string;occurrences?:number;evidenceCount?:number};
type Diagram={snapshotId:string;status:string;grouping:string;truncated:boolean;truncationReason:string|null;nodes:DiagramNode[];edges:DiagramEdge[]};
export function downloadText(filename:string,mime:string,value:string){
  const blob=new Blob([value],{type:mime}),url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const clean=(value:string)=>value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g," ").replace(/[\r\n\t]/g," ");
const xml=(value:string)=>clean(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&apos;"}[c]!));
const mermaid=(value:string)=>[...clean(value)].map(c=>/[a-zA-Z0-9 _./:-]/.test(c)?c:"#"+c.codePointAt(0)+";").join("");
const edgeLabel=(e:DiagramEdge)=>e.kind+" / "+e.resolution+(e.occurrences!==undefined?" x"+e.occurrences:"");
export function exportDiagram(format:"json"|"mermaid"|"svg",g:Diagram){
  if(g.nodes.length>1000||g.edges.length>5000)throw new Error("Export budget exceeded.");
  const note="Snapshot "+g.snapshotId+" | "+g.status+" | grouping "+g.grouping+" | "+(g.truncated?"TRUNCATED: "+g.truncationReason:"bounded static analysis, not runtime");
  if(format==="json"){
    const value=JSON.stringify({schemaVersion:1,format:"atlas-diagram",...g,notice:note},null,2);
    if(value.length>16*1024*1024)throw new Error("Export size limit exceeded.");
    downloadText("atlas-graph.json","application/json",value);return;
  }
  const ids=new Map(g.nodes.map((n,i)=>[n.id,"n"+i]));
  if(format==="mermaid"){
    const lines=["flowchart LR","  %% "+mermaid(note)];
    for(const n of g.nodes)lines.push("  "+ids.get(n.id)+'["'+mermaid(n.label+" | "+n.kind+" | "+n.path+(n.line?":"+n.line:"")+(n.members?" | "+n.members.length+" members; "+n.internalCount+" internal":""))+'"]');
    for(const e of g.edges)if(ids.has(e.fromId)&&ids.has(e.toId))lines.push("  "+ids.get(e.fromId)+(e.resolution==="resolved"?" --> ":" -.-> ")+'|"'+mermaid(edgeLabel(e))+'"| '+ids.get(e.toId));
    lines.push("  %% Solid: resolved; dashed: candidates or boundaries. JSON includes evidence.");
    downloadText("atlas-graph.mmd","text/plain",lines.join("\n"));return;
  }
  const minX=Math.min(0,...g.nodes.map(n=>n.x)),minY=Math.min(0,...g.nodes.map(n=>n.y));
  const maxX=Math.max(750,...g.nodes.map(n=>n.x+230)),maxY=Math.max(100,...g.nodes.map(n=>n.y+86));
  const width=maxX-minX+80,height=maxY-minY+132;
  if(!Number.isFinite(width)||!Number.isFinite(height)||width>200000||height>200000)throw new Error("Export dimensions exceeded.");
  const at=new Map(g.nodes.map(n=>[n.id,{x:n.x-minX+40,y:n.y-minY+90}]));
  const parts=['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+width+' '+height+'" role="img">','<title>CodeFlow Atlas static graph</title>','<desc>'+xml(note)+'</desc>',
    '<defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0L7 3.5L0 7Z" fill="#64748b"/></marker></defs>',
    '<rect width="100%" height="100%" fill="#fff"/>','<g font-family="sans-serif" fill="#172337"><text x="20" y="25" font-size="16" font-weight="bold">CodeFlow Atlas</text>',
    '<text x="20" y="45" font-size="10">'+xml(note.slice(0,200))+'</text><text x="20" y="62" font-size="10">Solid: resolved / dashed: candidate or boundary. JSON includes evidence.</text>'];
  for(const e of g.edges){
    const a=at.get(e.fromId),b=at.get(e.toId);if(!a||!b)continue;
    const x=a.x+230,y=a.y+43,tx=b.x,ty=b.y+43;
    const path=e.fromId===e.toId?"M"+x+" "+y+" c65 -60 65 60 0 20":"M"+x+" "+y+" L"+tx+" "+ty;
    parts.push('<g><title>'+xml(edgeLabel(e))+'</title><path d="'+path+'" fill="none" stroke="#64748b" stroke-width="1.5" marker-end="url(#arrow)"'+(e.resolution==="resolved"?"":' stroke-dasharray="5 4"')+'/><text x="'+((x+tx)/2)+'" y="'+((y+ty)/2-4)+'" text-anchor="middle" font-size="9">'+xml(edgeLabel(e).slice(0,80))+'</text></g>');
  }
  for(const n of g.nodes){
    const p=at.get(n.id)!;
    parts.push('<g transform="translate('+p.x+' '+p.y+')"><title>'+xml(n.label+" "+n.path)+'</title><rect width="230" height="86" rx="8" fill="#f1f5f9" stroke="#94a3b8"/><text x="12" y="19" font-size="10" fill="#285f98">'+xml(n.kind.slice(0,30))+'</text><text x="12" y="39" font-size="13" font-weight="bold">'+xml(n.label.slice(0,30))+'</text><text x="12" y="57" font-size="10">'+xml((n.path+(n.line?":"+n.line:"")).slice(0,38))+'</text>'+(n.members?'<text x="12" y="73" font-size="10">'+n.members.length+' members / '+n.internalCount+' internal</text>':"")+'</g>');
  }
  parts.push("</g></svg>");downloadText("atlas-graph.svg","image/svg+xml",parts.join("\n"));
}
