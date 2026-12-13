import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter,isAbsolute,join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

export function minimalEnv():NodeJS.ProcessEnv {
  const env:NodeJS.ProcessEnv={};
  if(process.platform==="win32"&&process.env.SystemRoot)env.SystemRoot=process.env.SystemRoot;
  return env;
}
export function findPython():{path:string;version:string}|null {
  // The installed launcher runs the private Node binary. In that
  // layout use only its sibling Python runtime, never a project/PATH binary.
  const win=process.platform==="win32";
  const packagedNode=fileURLToPath(new URL(win?"../../../runtime/node/node.exe":"../../../runtime/node/node",import.meta.url));
  const packaged=win?process.execPath.toLowerCase()===packagedNode.toLowerCase():process.execPath===packagedNode;
  const dirs=packaged?[fileURLToPath(new URL(win?"../../../runtime/python/":"../../../runtime/python/bin/",import.meta.url))]:
    (process.env.PATH??"").split(delimiter).filter(isAbsolute);
  const names=process.platform==="win32"?["python.exe","python3.exe"]:["python3","python"];
  for(const dir of dirs)for(const name of names){
    const cmd=join(dir,name);
    if(!existsSync(cmd)||cmd.toLowerCase().includes("windowsapps"))continue;
    const result=spawnSync(cmd,["-I","-S","-B","--version"],{
      cwd:tmpdir(),env:minimalEnv(),encoding:"utf8",timeout:3000,maxBuffer:4096,windowsHide:true,shell:false,
    });
    if(result.status===0){
      const version=(result.stdout+result.stderr).trim();
      if(/^Python 3\.(11|12|13)\.\d+$/.test(version))return {path:cmd,version};
    }
  }
  return null;
}
