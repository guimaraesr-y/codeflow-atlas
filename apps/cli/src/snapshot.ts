import {indexWorkspace,indexWithCache} from "@codeflow/core";
import {QueryError} from "@codeflow/query";
export async function loadGraph(workspace:string,options:{cache?:string;full?:boolean;cached?:boolean;expected?:string}={}){
  if(!options.cache)return indexWorkspace(workspace);
  const {GraphStore,cacheLocation}=await import("@codeflow/graph-store");
  if(options.cached){
    const {existsSync}=await import("node:fs");
    if(!existsSync(cacheLocation(workspace,options.cache).path))throw new QueryError("No cached snapshot; run index with --cache first");
  }
  const store=new GraphStore(workspace,options.cache,{readOnly:options.cached??false});
  try{
    if(options.cached){
      const graph=store.latest(options.expected);
      if(!graph)throw new QueryError("No matching complete cached snapshot; run index with --cache first");
      return graph;
    }
    const {graph,stats}=indexWithCache(workspace,store,{full:options.full??false});
    console.error("cache: "+JSON.stringify(stats));
    return graph;
  }finally{store.close();}
}
