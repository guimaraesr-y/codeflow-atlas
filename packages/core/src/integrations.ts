import type {Graph,Edge,Diagnostic} from "@codeflow/contracts";
import {sha} from "./discovery.js";

const methods=new Set(["GET","POST","PUT","PATCH","DELETE","HEAD","OPTIONS"]);
type Service={origin:string;root:string};
type Facts=Pick<Graph,"sources"|"symbols"|"boundaries"|"edges">;
function originOf(value:string){
  try{
    if(!/^https?:\/\/[^/?#\\\s]+\/?$/i.test(value)||value.length>1024)return;
    const u=new URL(value);
    if(!["http:","https:"].includes(u.protocol)||u.username||u.password||u.pathname!=="/"||u.search||u.hash||value.includes("?")||value.includes("#"))return;
    return u.origin;
  }catch{return;}
}
function rootValid(value:string){
  return value==="."||value.length<=4096&&value.split("/").every(p=>p!==""&&p!=="."&&p!==".."&&!/[\\:\u0000-\u001f]/.test(p));
}
function parse(text:string):Service[]{
  const v:unknown=JSON.parse(text);
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==1||!("services" in v)||!Array.isArray(v.services)||v.services.length>100)throw new Error("Invalid config");
  const seen=new Set<string>(),services:Service[]=[];
  for(const item of v.services as unknown[]){
    if(!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).length!==2||!("origin" in item)||!("root" in item)||typeof item.origin!=="string"||typeof item.root!=="string")throw new Error("Invalid service");
    const origin=originOf(item.origin);
    if(!origin||seen.has(origin)||!rootValid(item.root))throw new Error("Invalid origin/root");
    seen.add(origin);services.push({origin,root:item.root});
  }
  return services;
}
const literalPath=(v:unknown):v is string=>typeof v==="string"&&v.length<=512&&/^\/[A-Za-z0-9_./~-]*$/.test(v)&&!v.includes("//")&&!v.split("/").some(s=>s==="."||s==="..");
const inRoot=(file:string,root:string)=>root==="."||file.startsWith(root+"/");
export function linkHTTP(facts:Facts,config:string|undefined):{edges:Edge[];diagnostics:Diagnostic[]}{
  const edges:Edge[]=[],diagnostics:Diagnostic[]=[];
  if(config===undefined)return {edges,diagnostics};
  const warn=(code:string,message:string)=>diagnostics.push({severity:"warning",code,message,recoverable:true});
  let services:Service[];
  try{services=parse(config);}catch{warn("INTEGRATION_CONFIG_INVALID","Invalid codeflow.config.json; no HTTP links created");return {edges,diagnostics};}
  const serviceByOrigin=new Map(services.map(s=>[s.origin,s]));
  const sources=new Map(facts.sources.map(s=>[s.fileId,s]));
  const symbols=new Map(facts.symbols.map(s=>[s.id,s]));
  const boundaries=new Map(facts.boundaries.filter(b=>b.kind==="http").map(b=>[b.id,b]));
  const routes=new Map<string,Graph["symbols"]>();
  for(const symbol of facts.symbols){
    const a=symbol.attributes,source=sources.get(symbol.fileId);
    if(symbol.kind!=="entry"||a.entryType!=="http"||!source||source.parseStatus!=="parsed"||typeof a.method!=="string"||!methods.has(a.method)||!literalPath(a.path))continue;
    const key=a.method+" "+a.path,list=routes.get(key)??[];
    list.push(symbol);routes.set(key,list);
  }
  let scanned=0;
  for(const e of facts.edges){
    if(e.kind!=="http_candidate")continue;
    const boundary=boundaries.get(e.toId),from=symbols.get(e.fromId),contract=boundary?.contract;
    const source=from&&sources.get(from.fileId);
    if(!source||source.parseStatus!=="parsed"||!contract||typeof contract.origin!=="string"||typeof contract.method!=="string"||!methods.has(contract.method)||!literalPath(contract.path))continue;
    const service=serviceByOrigin.get(contract.origin);
    if(!service)continue;
    const group:Graph["symbols"]=[];
    for(const target of routes.get(contract.method+" "+contract.path)??[]){
      if(++scanned>100000){warn("INTEGRATION_LIMIT","HTTP link candidate budget exceeded");return {edges,diagnostics};}
      const dest=sources.get(target.fileId)!;
      if((source.language==="python")===(dest.language==="python")||!inRoot(dest.relativePath,service.root))continue;
      group.push(target);
    }
    if(group.length+edges.length>10000){warn("INTEGRATION_LIMIT","HTTP edge budget exceeded; remaining candidates omitted");return {edges,diagnostics};}
    const candidateGroupId="http-group:"+sha(e.id+"\0"+service.origin+"\0"+service.root);
    for(const target of group){
      const dest=sources.get(target.fileId)!;
      edges.push({id:"http-link:"+sha(e.id+"\0"+target.id),fromId:e.fromId,toId:target.id,kind:"http_candidate",
        resolution:group.length>1?"ambiguous":"inferred",...(group.length>1?{candidateGroupId}:{}),
        attributes:{origin:service.origin,serviceRoot:service.root,method:contract.method,path:contract.path,configHash:sha(config)},
        evidence:[...e.evidence,{fileId:dest.fileId,sourceHash:dest.contentHash,span:target.span,ruleId:"A-17",adapterVersion:"http-0.1",
          rationale:"Exact HTTP method/path and configured destination root; runtime reachability not proven"}]});
    }
  }
  return {edges,diagnostics};
}
