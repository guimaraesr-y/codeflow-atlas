import { hash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, opendirSync, realpathSync, type Dirent } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import ignore from "ignore";
import type { Diagnostic, Source } from "@codeflow/contracts";

export const sha = (value: string | Uint8Array) => hash("sha256",value,"hex");
export interface InputFile { source: Source; text?: string }
export interface Discovery {
  files: InputFile[]; configs: Map<string, string>; diagnostics: Diagnostic[];
  rootKey: string; partial: boolean;
}
export interface Limits { maxFiles: number; maxFileBytes: number; maxTotalBytes: number; maxEntries: number }
const defaults: Limits = {maxFiles:50000,maxFileBytes:2*1024*1024,maxTotalBytes:512*1024*1024,maxEntries:500000};
const excluded = new Set([".git","node_modules",".venv","venv","dist","build","__pycache__",".codeflow",".next",".cache",".pytest_cache","coverage"]);
function secret(name: string): boolean {
  const n=name.toLowerCase();
  return n.startsWith(".env") || /\.(pem|key|pfx|p12|keystore)$/.test(n) || /^(credentials|secrets|id_rsa|id_ed25519)(\.|$)/.test(n);
}
function language(name: string): Source["language"] | undefined {
  if (/\.(ts|tsx|mts|cts)$/.test(name)) return "typescript";
  if (/\.(js|jsx|mjs|cjs)$/.test(name)) return "javascript";
  if (/\.py$/.test(name)) return "python";
}
const isConfig = (name: string) => name === "codeflow.config.json" || name === "package.json" || name === "tsconfig.json" || name === "jsconfig.json" || /^tsconfig\..+\.json$/.test(name);
const within = (root: string, path: string) => {
  const rel=relative(root,path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".."+sep));
};
const same = (a: string,b: string) => process.platform === "win32" ? a.toLowerCase()===b.toLowerCase() : a===b;
// Select one resolver for the entire walk. Windows can expose the same root
// through a different native spelling (notably redirected temporary directories).
// Preserve the JS canonical identity used by file IDs and SQLite. When native
// resolution cannot agree on that root, fall back to the original JS resolver,
// with all per-file containment, link, identity and post-read checks intact.
function resolverForRoot(root:string):(path:string)=>string{
  if(process.platform==="win32"){
    try{if(same(realpathSync.native(root),root))return path=>realpathSync.native(path);}
    catch{/* The original resolver still has to pass all guards. */}
  }
  return path=>realpathSync(path);
}
function boundedRead(root: string, path: string, limit: number,resolveCheckedPath:(path:string)=>string): Buffer {
  const before=lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink!==1 || before.size>limit) throw new Error("unsafe or oversized file");
  const real=resolveCheckedPath(path);
  if(!within(root,real) || !same(real,path)) throw new Error("path escaped or redirected");
  const fd=openSync(path, constants.O_RDONLY | (process.platform==="win32"?0:constants.O_NOFOLLOW));
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile() || stat.nlink!==1 || stat.size>limit || stat.ino!==before.ino || stat.dev!==before.dev) throw new Error("file changed");
    const data=Buffer.alloc(stat.size+1);
    let offset=0;
    while(offset<data.length) { const n=readSync(fd,data,offset,data.length-offset,null); if(!n) break; offset+=n; }
    const after=fstatSync(fd);
    if(offset!==stat.size || after.nlink!==1 || after.size!==stat.size || after.mtimeMs!==stat.mtimeMs || after.ctimeMs!==stat.ctimeMs || !same(resolveCheckedPath(path),real)) throw new Error("file changed during read");
    return data.subarray(0,offset);
  } finally {closeSync(fd);}
}
type Rules = { base: string; matcher: ReturnType<typeof ignore> };
export function discover(input: string, limits: Partial<Limits> = {}): Discovery {
  const caps={...defaults,...limits};
  for(const n of Object.values(caps)) if(!Number.isSafeInteger(n) || n<1) throw new Error("invalid discovery budget");
  const given=lstatSync(input);
  if(!given.isDirectory() || given.isSymbolicLink()) throw new Error("workspace must be a real directory");
  const root=realpathSync(input),resolveCheckedPath=resolverForRoot(root);
  const result: Discovery={rootKey:sha(root),files:[],configs:new Map(),diagnostics:[],partial:false};
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let bytes=0, candidates=0, excludedCount=0, visitedEntries=0, stopped=false;
  function warn(code:string,message:string) {
    result.partial=true;
    if(result.diagnostics.length<1000) result.diagnostics.push({severity:"warning",code,message,recoverable:true});
  }
  function load(path:string, rel:string): Buffer | undefined {
    if(candidates>=caps.maxFiles || bytes>=caps.maxTotalBytes) {
      if(!stopped) warn("DISCOVERY_LIMIT","Global file or byte budget reached");
      stopped=true; return;
    }
    candidates++;
    try {
      const data=boundedRead(root,path,Math.min(caps.maxFileBytes,caps.maxTotalBytes-bytes),resolveCheckedPath);
      bytes+=data.length; return data;
    } catch {warn("FILE_SKIPPED","Unreadable, unsafe or oversized: "+rel);}
  }
  function walk(dir:string, prefix:string, inherited:Rules[], depth:number) {
    if(stopped) return;
    if(depth>128) {warn("DEPTH_LIMIT","Directory depth limit: "+prefix); return;}
    const entries: Dirent[]=[];
    try {
      if(lstatSync(dir).isSymbolicLink() || !same(resolveCheckedPath(dir),dir) || !within(root,dir)) throw new Error("redirected");
      const handle=opendirSync(dir,{bufferSize:256});
      try {
        let entry:Dirent|null;
        while((entry=handle.readSync())!==null) {
          if(++visitedEntries>caps.maxEntries) {
            warn("ENTRY_LIMIT","Directory entry budget reached; directory skipped");
            stopped=true;return;
          }
          entries.push(entry);
        }
      } finally {handle.closeSync();}
      entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    } catch {warn("DIRECTORY_SKIPPED","Directory unreadable or redirected: "+(prefix||".")); return;}
    const rules=[...inherited];
    if(entries.some(e=>e.name===".gitignore")) {
      const data=load(join(dir,".gitignore"),prefix+".gitignore");
      if(data) try {rules.push({base:prefix,matcher:ignore().add(decoder.decode(data))});}
      catch {warn("IGNORE_INVALID","Invalid .gitignore: "+prefix+".gitignore");}
    }
    for(const entry of entries) {
      if(stopped) break;
      const name=entry.name, rel=prefix+name, path=join(dir,name);
      if(name===".gitignore") continue;
      if(excluded.has(name.toLowerCase()) || secret(name)) {excludedCount++; continue;}
      // Reject ambiguous path syntax on every platform; don't emit unrepresentable source IDs.
      if(name.includes(":") || name.includes("\\")) {warn("PATH_SKIPPED","Unsupported path syntax"); continue;}
      if(entry.isSymbolicLink()) {warn("LINK_SKIPPED","Symbolic link or junction skipped: "+rel);continue;}
      let ignored=false;
      for(const rule of rules) {
        const match=rule.matcher.test(rel.slice(rule.base.length)+(entry.isDirectory()?"/":""));
        if(match.ignored) ignored=true;
        if(match.unignored) ignored=false;
      }
      if(ignored) {excludedCount++; continue;}
      if(entry.isDirectory()) {walk(path,rel+"/",rules,depth+1);continue;}
      const lang=language(name);
      if(!lang && !isConfig(name)) continue;
      if(!entry.isFile()) {warn("SPECIAL_FILE","Special file skipped: "+rel);continue;}
      const data=load(path,rel);
      if(!data) continue;
      let contents:string|undefined;
      try {contents=decoder.decode(data);} catch {warn("ENCODING_UNSUPPORTED","Invalid UTF-8: "+rel);}
      if(lang) {
        const source: Source={fileId:"file:"+sha(result.rootKey+"\0"+rel),relativePath:rel,language:lang,
          contentHash:sha(data),encoding:"utf-8",size:data.length,parseStatus:contents===undefined?"failed":"skipped"};
        result.files.push(contents===undefined?{source}:{source,text:contents});
      } else if(contents!==undefined) result.configs.set(rel,contents);
    }
  }
  walk(root,"",[],0);
  if(excludedCount) result.diagnostics.push({severity:"info",code:"EXCLUDED",message:`${excludedCount} entries excluded by default or ignore rules`,recoverable:true});
  return result;
}

// Only previously indexed file IDs are accepted by the caller. Verify source identity and current bytes.
export function readIndexedSource(root:string,source:Source):string {
  const segments=source.relativePath.split("/");
  if(!segments.length||segments.some(s=>!s||s==="."||s===".."||s.includes(":")||s.includes("\\")||s.includes("\0")||excluded.has(s.toLowerCase())||secret(s)))throw new Error("Unsafe source");
  const resolveCheckedPath=resolverForRoot(root);
  if(lstatSync(root).isSymbolicLink()||!same(resolveCheckedPath(root),root)||source.fileId!=="file:"+sha(sha(root)+"\0"+source.relativePath))throw new Error("Workspace changed");
  let path=root;
  for(const s of segments.slice(0,-1)){
    path=join(path,s);const st=lstatSync(path);
    if(!st.isDirectory()||st.isSymbolicLink()||!same(resolveCheckedPath(path),path))throw new Error("Unsafe source directory");
  }
  path=join(path,segments.at(-1)!);
  if(language(segments.at(-1)!)!==source.language||source.encoding!=="utf-8")throw new Error("Unsupported source");
  const bytes=boundedRead(root,path,defaults.maxFileBytes,resolveCheckedPath);
  if(bytes.length!==source.size||sha(bytes)!==source.contentHash)throw new Error("Stale source");
  return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
}
