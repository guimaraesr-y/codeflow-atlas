import {lstatSync,realpathSync} from "node:fs";
import {indexWorkspace,prepareIndexWithCache} from "@codeflow/core";
import {GraphStore} from "@codeflow/graph-store";
import type {IndexProgress} from "@codeflow/contracts";
if(!process.send)throw new Error("Worker context required");
process.once("message",(message:unknown)=>{
  try{
    if(!message||typeof message!=="object"||!("root" in message))throw new Error("Invalid worker input");
    const root=message.root,cache="cache" in message?message.cache:undefined;
    if(typeof root!=="string"||!lstatSync(root).isDirectory()||lstatSync(root).isSymbolicLink()||realpathSync(root)!==root)throw new Error("Workspace changed");
    const progress=(event:IndexProgress)=>process.send!({kind:"progress",event});
    let result;
    if(typeof cache==="string"){
      const store=new GraphStore(root,cache,{readOnly:true});
      try{const prepared=prepareIndexWithCache(root,store,progress);result={graph:prepared.graph,parts:prepared.stats.snapshotReused?undefined:prepared.parts,fingerprint:prepared.fingerprint};}
      finally{store.close();}
    }else result={graph:indexWorkspace(root,{},progress)};
    if(!lstatSync(root).isDirectory()||lstatSync(root).isSymbolicLink()||realpathSync(root)!==root)throw new Error("Workspace changed");
    process.send!({kind:"result",result},undefined,{},(error:Error|null)=>{
      if(error)process.exitCode=1;
      process.disconnect?.();
    });
  }catch{process.exitCode=1;process.disconnect?.();}
});
