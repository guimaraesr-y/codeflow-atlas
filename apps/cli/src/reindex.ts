import {Worker} from "node:worker_threads";
import {Graph} from "@codeflow/contracts";
export function reindexWorkspace(root:string):Promise<Graph>{
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL("./reindex-worker.js",import.meta.url),{workerData:root,execArgv:[],resourceLimits:{maxOldGenerationSizeMb:1536}});
    let value:unknown,received=false;
    worker.once("message",message=>{received=true;value=message;});
    worker.once("error",reject);
    worker.once("exit",code=>{
      if(code!==0||!received){reject(new Error("Index worker failed"));return;}
      try{resolve(Graph.parse(value));}catch{reject(new Error("Invalid index worker result"));}
    });
  });
}
