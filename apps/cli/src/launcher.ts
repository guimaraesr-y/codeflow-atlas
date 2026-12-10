// Private parent-controlled desktop host. Closing stdin cancels startup or active reindex.
import {lstatSync,realpathSync} from "node:fs";
import {basename} from "node:path";
import {GraphStore} from "@codeflow/graph-store";
import {readIndexedSource} from "@codeflow/core";
import {startServer} from "@codeflow/server";
import {prepareReindexWorkspace,reindexWorkspace} from "./reindex.js";
import {persistentViews} from "./view-store.js";
const send=(event:object)=>console.log(JSON.stringify(event));
export async function launchDesktop(workspace:string,cache?:string):Promise<number>{
  const abort=new AbortController();
  let server:Awaited<ReturnType<typeof startServer>>|undefined;
  let closePromise:Promise<void>|undefined;
  const stop=()=>{abort.abort();if(server)closePromise??=server.close();};
  process.stdin.once("end",stop);
  process.stdin.once("error",stop);
  process.stdin.resume();
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
  try{
    if(!lstatSync(workspace).isDirectory()||lstatSync(workspace).isSymbolicLink())throw new Error("Invalid workspace");
    const root=realpathSync(workspace);
    const persistence=cache?persistentViews(root,cache):undefined;
    if(cache){const store=new GraphStore(root,cache);store.close();}
    const progress=(event:object)=>{if(!abort.signal.aborted)send({event:"progress",...event});};
    const prepared=cache?await prepareReindexWorkspace(root,cache,progress,abort.signal):
      {graph:await reindexWorkspace(root,progress,abort.signal),parts:undefined,fingerprint:undefined};
    if(abort.signal.aborted)return 0;
    const graph=persistence&&prepared.graph.snapshot.status==="complete"?
      persistence.publish(prepared.graph,prepared.parts,prepared.fingerprint):prepared.graph;
    if(abort.signal.aborted)return 0;
    server=await startServer(graph,{workspaceName:basename(root),readSource:source=>readIndexedSource(root,source),
      reindex:(report,signal)=>cache?prepareReindexWorkspace(root,cache,report,signal):reindexWorkspace(root,report,signal),
      ...(persistence?{views:persistence,publishReindex:persistence.publish,preferences:{read:persistence.readPreferences,save:persistence.savePreferences}}:{})});
    if(!abort.signal.aborted){
      send({event:"ready",url:server.launchUrl,status:graph.snapshot.status,files:graph.sources.length});
      await new Promise<void>(resolve=>abort.signal.addEventListener("abort",()=>resolve(),{once:true}));
    }
    stop();await closePromise;return 0;
  }catch{
    if(abort.signal.aborted)return 0;
    send({event:"error",message:"Could not start Atlas. Check installation, workspace and cache."});
    return 3;
  }finally{
    process.stdin.removeListener("end",stop);process.stdin.removeListener("error",stop);process.stdin.pause();
    process.removeListener("SIGINT",stop);process.removeListener("SIGTERM",stop);
    if(server){stop();await closePromise;}
  }
}
