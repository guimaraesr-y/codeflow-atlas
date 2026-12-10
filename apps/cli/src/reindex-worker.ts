import {parentPort,workerData} from "node:worker_threads";
import {lstatSync,realpathSync} from "node:fs";
import {indexWorkspace,prepareIndexWithCache} from "@codeflow/core";
import {GraphStore} from "@codeflow/graph-store";
if(!parentPort)throw new Error("Worker context required");
const {root,cache}=workerData as {root:unknown;cache?:unknown};
if(typeof root!=="string"||!lstatSync(root).isDirectory()||lstatSync(root).isSymbolicLink()||realpathSync(root)!==root)throw new Error("Workspace changed");
const port=parentPort;
const progress=(event:Parameters<NonNullable<Parameters<typeof indexWorkspace>[2]>>[0])=>port.postMessage({kind:"progress",event});
let result;
if(typeof cache==="string"){
  const store=new GraphStore(root,cache,{readOnly:true});
  try{const prepared=prepareIndexWithCache(root,store,progress);result={graph:prepared.graph,parts:prepared.parts};}
  finally{store.close();}
}else result={graph:indexWorkspace(root,{},progress)};
if(!lstatSync(root).isDirectory()||lstatSync(root).isSymbolicLink()||realpathSync(root)!==root)throw new Error("Workspace changed");
port.postMessage({kind:"result",result});
port.close();
