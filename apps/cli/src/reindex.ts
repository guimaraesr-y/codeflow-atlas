import {Worker} from "node:worker_threads";
import {Graph,IndexProgress,IndexPartition} from "@codeflow/contracts";
type Prepared={graph:Graph;parts?:IndexPartition[]};
export async function reindexWorkspace(root:string,progress?:(event:IndexProgress)=>void):Promise<Graph>{
  return (await run(root,undefined,progress)).graph;
}
export function prepareReindexWorkspace(root:string,cache:string,progress?:(event:IndexProgress)=>void):Promise<Prepared>{
  return run(root,cache,progress);
}
function run(root:string,cache:string|undefined,progress?:(event:IndexProgress)=>void):Promise<Prepared>{
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL("./reindex-worker.js",import.meta.url),{workerData:{root,cache},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:1536}});
    let value:unknown,received=false;
    worker.on("message",(message:unknown)=>{
      if(!message||typeof message!=="object")return;
      if("kind" in message&&message.kind==="progress"&&"event" in message){
        const parsed=IndexProgress.safeParse(message.event);if(parsed.success&&!received)progress?.(parsed.data);
      }else if("kind" in message&&message.kind==="result"&&"result" in message&&!received){received=true;value=message.result;}
    });
    worker.once("error",reject);
    worker.once("exit",code=>{
      if(code!==0||!received){reject(new Error("Index worker failed"));return;}
      try{
        if(!value||typeof value!=="object"||!("graph" in value))throw new Error("Invalid result");
        const graph=Graph.parse(value.graph);
        if(cache!==undefined){
          if(!("parts" in value)||!Array.isArray(value.parts)||value.parts.length>2)throw new Error("Invalid partitions");
          const parts=value.parts.map(p=>IndexPartition.parse(p));
          if(new Set(parts.map(p=>p.language)).size!==parts.length)throw new Error("Duplicate partition");
          resolve({graph,parts});
        }else resolve({graph});
      }catch{reject(new Error("Invalid index worker result"));}
    });
  });
}
