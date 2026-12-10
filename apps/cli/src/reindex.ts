import {fork,execFile} from "node:child_process";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {Graph,IndexProgress,IndexPartition} from "@codeflow/contracts";
type Prepared={graph:Graph;parts?:IndexPartition[];fingerprint?:string};
export async function reindexWorkspace(root:string,progress?:(event:IndexProgress)=>void,signal?:AbortSignal):Promise<Graph>{
  return (await run(root,undefined,progress,signal)).graph;
}
export function prepareReindexWorkspace(root:string,cache:string,progress?:(event:IndexProgress)=>void,signal?:AbortSignal):Promise<Prepared>{
  return run(root,cache,progress,signal);
}
function run(root:string,cache:string|undefined,progress?:(event:IndexProgress)=>void,signal?:AbortSignal):Promise<Prepared>{
  return new Promise((resolve,reject)=>{
    const cancelled=()=>new Error("Index cancelled");
    if(signal?.aborted){reject(cancelled());return;}
    // Separate process group, not a thread blocked in synchronous analyzer subprocesses.
    const child=fork(fileURLToPath(new URL("./reindex-worker.js",import.meta.url)),[],{
      cwd:tmpdir(),execArgv:["--max-old-space-size=1536"],detached:process.platform!=="win32",
      stdio:["ignore","ignore","ignore","ipc"],serialization:"advanced",
      env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,TMPDIR:process.env.TMPDIR},
    });
    let value:unknown,received=false,closed=false,failed=false,stopping=false;
    let termination:Promise<void>=Promise.resolve();
    const stop=()=>{
      if(stopping||closed)return;
      stopping=true;
      const pid=child.pid;
      if(!pid)return;
      if(process.platform==="win32"){
        // /T targets only this dedicated worker's tree. Do not fall back to killing
        // its parent alone: that could leave synchronous analyzer children alive.
        const systemRoot=process.env.SystemRoot;
        if(systemRoot)termination=new Promise<void>(done=>{
          execFile(join(systemRoot,"System32","taskkill.exe"),["/PID",String(pid),"/T","/F"],
            {windowsHide:true,timeout:2500},()=>done());
        });
      }else{
        try{process.kill(-pid,"SIGKILL");}catch{/* Already gone or OS denied; wait for close. */}
      }
    };
    signal?.addEventListener("abort",stop,{once:true});
    child.on("message",(message:unknown)=>{
      if(stopping||!message||typeof message!=="object")return;
      if("kind" in message&&message.kind==="progress"&&"event" in message){
        const parsed=IndexProgress.safeParse(message.event);if(parsed.success&&!received)progress?.(parsed.data);
      }else if("kind" in message&&message.kind==="result"&&"result" in message&&!received){received=true;value=message.result;}
    });
    child.once("error",()=>{failed=true;});
    child.once("close",code=>{
      closed=true;signal?.removeEventListener("abort",stop);
      void termination.then(()=>{
        if(signal?.aborted||stopping){reject(cancelled());return;}
        if(failed||code!==0||!received){reject(new Error("Index worker failed"));return;}
        try{
          if(!value||typeof value!=="object"||!("graph" in value))throw new Error("Invalid result");
          const graph=Graph.parse(value.graph);
          if(cache!==undefined){
            const fingerprint="fingerprint" in value?value.fingerprint:undefined;
            if(fingerprint!==undefined&&(typeof fingerprint!=="string"||!/^[0-9a-f]{64}$/.test(fingerprint)))throw new Error("Invalid fingerprint");
            if(!("parts" in value))throw new Error("Missing partitions");
            if(value.parts===undefined){
              if(!fingerprint||graph.snapshot.status!=="complete")throw new Error("Invalid cached snapshot result");
              resolve({graph,fingerprint});return;
            }
            if(!Array.isArray(value.parts)||value.parts.length>2)throw new Error("Invalid partitions");
            const parts=value.parts.map(p=>IndexPartition.parse(p));
            if(new Set(parts.map(p=>p.language)).size!==parts.length)throw new Error("Duplicate partition");
            resolve({graph,parts,...(fingerprint?{fingerprint}:{})});
          }else resolve({graph});
        }catch{reject(new Error("Invalid index worker result"));}
      });
    });
    child.send({root,cache},error=>{if(error){failed=true;stop();}});
    if(signal?.aborted)stop();
  });
}
