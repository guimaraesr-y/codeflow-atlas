import {GraphQuery,QueryError,type Direction,type Filter,type Budget} from "@codeflow/query";
import {EdgeKind,Resolution,type Graph} from "@codeflow/contracts";
import {loadGraph} from "./snapshot.js";
const usage="search <query> | flow <symbol-id> | path <from-id> <to-id> | cfg <symbol-id> | files | entries | diagnostics; all require --workspace <path>";
function parse(args:string[]){
  const command=args[0]!;
  const count=command==="path"?2:["diagnostics","files","entries"].includes(command)?0:1;
  const positional=args.slice(1,1+count);
  if(positional.length!==count||positional.some(s=>!s||s.startsWith("--")))throw new QueryError(usage);
  const common=["--workspace","--snapshot","--json","--cache","--cached"];
  const filters=["--mode","--edge-kinds","--resolutions","--language","--path-prefix","--exclude-tests","--exclude-boundaries","--max-nodes","--max-edges","--max-scanned"];
  const allowed=new Set([...common,...(command==="search"?["--limit","--cursor","--language"]:command==="flow"?["--direction","--depth",...filters]:command==="path"?["--depth",...filters]:command==="files"?filters:command==="entries"?["--framework","--entry-type","--method","--query","--language","--path-prefix","--exclude-tests","--limit","--cursor"]:command==="diagnostics"?["--severity","--offset","--limit"]:[])]);
  const flags=new Map<string,string>();
  const switches=new Set(["--json","--exclude-tests","--exclude-boundaries","--cached"]);
  for(let i=1+count;i<args.length;i++){
    const flag=args[i]!;
    if(!allowed.has(flag)||flags.has(flag))throw new QueryError("Unexpected or duplicate option: "+flag);
    if(switches.has(flag)){flags.set(flag,"true");continue;}
    const v=args[++i];if(!v||v.startsWith("--"))throw new QueryError("Missing value: "+flag);flags.set(flag,v);
  }
  const workspace=flags.get("--workspace");
  if(!workspace)throw new QueryError("--workspace is required");
  return {command,positional,flags,workspace};
}
export async function runQueryCommand(args:string[]):Promise<number>{
  try{
    const {command,positional,flags,workspace}=parse(args);
    const number=(key:string,def:number)=>{const v=flags.get(key);if(v===undefined)return def;if(!/^\d+$/.test(v))throw new QueryError("Invalid "+key);return Number(v);};
    const mode=flags.get("--mode")??(command==="files"?"dependencies":"calls");
    if(mode!=="calls"&&mode!=="dependencies"&&mode!=="integrations")throw new QueryError("Invalid --mode");
    const direction=flags.get("--direction")??"out";
    if(!["out","in","both"].includes(direction))throw new QueryError("Invalid --direction");
    const language=flags.get("--language");
    if(language!==undefined&&language!=="javascript"&&language!=="typescript"&&language!=="python")throw new QueryError("Invalid --language");
    const filter:Filter={includeTests:!flags.has("--exclude-tests"),includeBoundaries:!flags.has("--exclude-boundaries")};
    if(language)filter.languages=[language];
    const prefix=flags.get("--path-prefix");if(prefix!==undefined)filter.pathPrefix=prefix;
    const kinds=flags.get("--edge-kinds");if(kinds!==undefined){const p=EdgeKind.array().safeParse(kinds.split(","));if(!p.success)throw new QueryError("Invalid --edge-kinds");filter.edgeKinds=p.data;}
    const states=flags.get("--resolutions");if(states!==undefined){const p=Resolution.array().safeParse(states.split(","));if(!p.success)throw new QueryError("Invalid --resolutions");filter.resolutions=p.data;}
    const b:Partial<Budget>={maxNodes:number("--max-nodes",200),maxEdges:number("--max-edges",500),maxScanned:number("--max-scanned",50000)};
    const expected=flags.get("--snapshot"),cache=flags.get("--cache"),cached=flags.has("--cached");
    if(cached&&!cache)throw new QueryError("--cached requires --cache");
    const g=await loadGraph(workspace,{...(cache?{cache}:{}),cached,...(expected?{expected}:{})}),query=new GraphQuery(g);
    if(expected)query.assertSnapshot(expected);
    let result:unknown;
    if(command==="search"){
      const cursor=flags.get("--cursor");
      result=query.search(positional[0]!,{limit:number("--limit",50),...(cursor?{cursor}:{}),...(language?{language}:{})});
    }else if(command==="flow"){
      result=query.neighbors([positional[0]!],{direction:direction as Direction,depth:number("--depth",2),mode,filter,budget:b});
    }else if(command==="path"){
      result=query.path(positional[0]!,positional[1]!,{maxDepth:number("--depth",20),mode,filter,budget:b});
    }else if(command==="cfg")result=query.cfg(positional[0]!);
    else if(command==="files")result=query.fileGraph({mode,filter,budget:b});
    else if(command==="entries"){
      const framework=flags.get("--framework"),entryType=flags.get("--entry-type"),method=flags.get("--method"),q=flags.get("--query"),cursor=flags.get("--cursor");
      result=query.entries({filter,limit:number("--limit",50),...(framework?{framework}:{}),...(entryType?{entryType}:{}),
        ...(method?{method}:{}),...(q?{query:q}:{}),...(cursor?{cursor}:{})});
    }
    else{
      const severity=flags.get("--severity");
      if(severity!==undefined&&severity!=="info"&&severity!=="warning"&&severity!=="error")throw new QueryError("Invalid --severity");
      result=query.diagnostics({...(severity?{severity:severity as Graph["diagnostics"][number]["severity"]}:{}),limit:number("--limit",100),offset:number("--offset",0)});
    }
    console.log(JSON.stringify(cached?{...(result as object),sourceFreshness:"not_checked_cached_snapshot"}:result,null,2));
    const r=result as {truncated?:boolean;status?:string};
    return g.snapshot.status==="partial"||r.truncated||r.status==="partial"||r.status==="unavailable"?4:0;
  }catch(e){if(e instanceof QueryError){console.error(e.message);return 2;}console.error("Graph query failed: workspace unreadable or analyzer failed.");return 3;}
}
