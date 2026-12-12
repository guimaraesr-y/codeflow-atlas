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
  // The installed Windows launcher runs the private Node binary. In that
  // layout use only its sibling Python runtime, never a project/PATH binary.
  const packaged=process.platform==="win32"&&process.execPath.toLowerCase()===
    fileURLToPath(new URL("../../../runtime/node/node.exe",import.meta.url)).toLowerCase();
  const dirs=packaged?[fileURLToPath(new URL("../../../runtime/python/",import.meta.url))]:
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
