import {Worker} from "node:worker_threads";
import {Graph,IndexProgress} from "@codeflow/contracts";
export function reindexWorkspace(root:string,progress?:(event:IndexProgress)=>void):Promise<Graph>{
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL("./reindex-worker.js",import.meta.url),{workerData:root,execArgv:[],resourceLimits:{maxOldGenerationSizeMb:1536}});
    let value:unknown,received=false;
    worker.on("message",(message:unknown)=>{
      if(!message||typeof message!=="object")return;
      if("kind" in message&&message.kind==="progress"&&"event" in message){
        const parsed=IndexProgress.safeParse(message.event);if(parsed.success&&!received)progress?.(parsed.data);
      }else if("kind" in message&&message.kind==="result"&&"graph" in message&&!received){received=true;value=message.graph;}
    });
    worker.once("error",reject);
    worker.once("exit",code=>{
      if(code!==0||!received){reject(new Error("Index worker failed"));return;}
      try{resolve(Graph.parse(value));}catch{reject(new Error("Invalid index worker result"));}
    });
  });
}
