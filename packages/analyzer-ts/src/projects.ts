import ts from "typescript";
import { posix } from "node:path";

type Entries = { files: string[]; directories: string[] };
type MatchFiles = (path:string, extensions:readonly string[]|undefined, excludes:readonly string[]|undefined,
  includes:readonly string[]|undefined, caseSensitive:boolean, cwd:string, depth:number|undefined,
  entries:(p:string)=>Entries, realpath:(p:string)=>string)=>string[];
// The pinned TS compiler's matcher is not public typed API. Fail explicitly if it changes.
const matchFiles=(ts as unknown as {matchFiles?:MatchFiles}).matchFiles;
const ROOT="/workspace";
const norm=(p:string)=>posix.normalize(p.replaceAll("\\","/"));
const inside=(p:string)=>p===ROOT||p.startsWith(ROOT+"/");
const defaultOptions:ts.CompilerOptions={target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext,jsx:ts.JsxEmit.Preserve,allowJs:true};
// Preserve the Atlas NodeNext fallback for absent module options, but
// honor the pinned compiler's implicit resolver when a project specifies
// module and leaves moduleResolution unspecified (including inherited options).
function implicitResolution(module:ts.ModuleKind):ts.ModuleResolutionKind{
  switch(module){
    case ts.ModuleKind.CommonJS:return ts.ModuleResolutionKind.Node10;
    case ts.ModuleKind.Node16:
    case ts.ModuleKind.Node18:
    case ts.ModuleKind.Node20:return ts.ModuleResolutionKind.Node16;
    case ts.ModuleKind.NodeNext:return ts.ModuleResolutionKind.NodeNext;
    case ts.ModuleKind.Preserve:return ts.ModuleResolutionKind.Bundler;
    default:return ts.ModuleResolutionKind.Classic;
  }
}
function safeOptions(o:ts.CompilerOptions):ts.CompilerOptions {
  const moduleResolution=o.moduleResolution??(o.module===undefined?ts.ModuleResolutionKind.NodeNext:implicitResolution(o.module));
  return {...defaultOptions,...o,moduleResolution,allowJs:true,noLib:true,noEmit:true,skipLibCheck:true,noResolve:false,plugins:[],incremental:false,composite:false};
}
type Manifest={name?:unknown,type?:unknown,main?:unknown,dependencies?:unknown,devDependencies?:unknown,peerDependencies?:unknown,optionalDependencies?:unknown,workspaces?:unknown};
const record=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
const packageName=(s:string)=>/^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+$/.test(s)&&!s.split("/").some(x=>x==="."||x==="..");
export function projectResolution(fs:ReadonlyMap<string,string>, sourceNames:readonly string[], diagnostic:(code:string,message:string)=>void) {
  const entries=new Map<string,Entries>();
  function get(dir:string):Entries {
    let e=entries.get(dir);if(!e){e={files:[],directories:[]};entries.set(dir,e);}return e;
  }
  for(const f of fs.keys()) {
    get(posix.dirname(f)).files.push(posix.basename(f));
    let dir=posix.dirname(f);
    while(dir!=="/") {
      const parent=posix.dirname(dir), name=posix.basename(dir),e=get(parent);
      if(!e.directories.includes(name)) e.directories.push(name);
      dir=parent;
    }
  }
  for(const e of entries.values()){e.files.sort();e.directories.sort();}
  const virtualHost:ts.ModuleResolutionHost={
    fileExists:p=>fs.has(norm(p)),readFile:p=>fs.get(norm(p)),directoryExists:p=>entries.has(norm(p)),
    getDirectories:p=>entries.get(norm(p))?.directories??[],realpath:norm,getCurrentDirectory:()=>ROOT,
    useCaseSensitiveFileNames:true,
  };
  const projects=new Map<string,ts.ParsedCommandLine>(), invalid=new Set<string>();
  const primary=[...fs.keys()].filter(p=>/\/(tsconfig|jsconfig)\.json$/.test(p))
    .filter(p=>!p.endsWith("/jsconfig.json")||!fs.has(posix.join(posix.dirname(p),"tsconfig.json"))).sort();
  const queue=[...primary], seen=new Set<string>();
  if(!matchFiles&&queue.length) diagnostic("CONFIG_MATCHER","Pinned TypeScript config matcher unavailable");
  while(queue.length&&seen.size<256) {
    const path=queue.shift()!;
    if(seen.has(path))continue;
    seen.add(path);
    const cfg=ts.getParsedCommandLineOfConfigFile(path,{allowJs:true},{
      ...virtualHost,useCaseSensitiveFileNames:true,getCurrentDirectory:()=>ROOT,
      readDirectory:(p,extensions,excludes,includes,depth)=>matchFiles?matchFiles(norm(p),extensions,excludes,includes,true,ROOT,depth,
        q=>entries.get(norm(q))??{files:[],directories:[]},norm):[],
      onUnRecoverableConfigFileDiagnostic:d=>diagnostic("CONFIG_PARSE",path.slice(ROOT.length+1)+": TS"+d.code),
    });
    if(!cfg)continue;
    projects.set(path,cfg);
    for(const err of cfg.errors) if(err.code!==18003) {invalid.add(path);diagnostic("CONFIG_OPTIONS",path.slice(ROOT.length+1)+": TS"+err.code);}
    for(const ref of cfg.projectReferences??[]) {
      const refPath=norm(ts.resolveProjectReferencePath(ref));
      if(!inside(refPath)||!fs.has(refPath)) diagnostic("CONFIG_REFERENCE","Reference outside indexed config set in "+path.slice(ROOT.length+1));
      else if(!seen.has(refPath)) queue.push(refPath);
    }
  }
  if(queue.length)diagnostic("CONFIG_LIMIT","Project configuration count exceeds 256");
  const assignments=new Map<string,string[]>();
  for(const [path,project] of projects)for(const file of project.fileNames){
    const f=norm(file), list=assignments.get(f)??[];list.push(path);assignments.set(f,list);
  }
  const perFile=new Map<string,ts.CompilerOptions>(), uncertain=new Set<string>();
  const optionKey=(p:string)=>JSON.stringify(projects.get(p)?.options??{});
  const noProject:string[]=[];
  for(const file of sourceNames) {
    const matches=(assignments.get(file)??[]).sort((a,b)=>posix.dirname(b).length-posix.dirname(a).length||(a<b?-1:a>b?1:0));
    const first=matches[0];
    if(first){
      perFile.set(file,safeOptions(projects.get(first)!.options));
      if(invalid.has(first))uncertain.add(file);
      const peers=matches.filter(p=>posix.dirname(p).length===posix.dirname(first).length);
      if(peers.some(p=>optionKey(p)!==optionKey(first))) {
        uncertain.add(file);diagnostic("CONFIG_AMBIGUOUS","Overlapping configurations for "+file.slice(ROOT.length+1));
      }
    }else{
      perFile.set(file,safeOptions({}));
      if(primary.some(p=>file.startsWith(posix.dirname(p)+"/"))){uncertain.add(file);noProject.push(file);}
    }
  }
  if(noProject.length)diagnostic("CONFIG_UNASSIGNED",noProject.length+" source file(s) outside configured project membership; default options used");
  const manifests=new Map<string,Manifest>(), names=new Map<string,string[]>();
  for(const [path,body] of fs)if(path.endsWith("/package.json")){
    const dir=posix.dirname(path);
    try {
      const m=record(JSON.parse(body)) as Manifest;manifests.set(dir,m);
      if(dir!==ROOT&&typeof m.name==="string"&&packageName(m.name)){
        const list=names.get(m.name)??[];list.push(dir);names.set(m.name,list);
      }
    }catch{diagnostic("PACKAGE_JSON","Invalid package manifest: "+path.slice(ROOT.length+1));}
  }
  for(const [name,dirs] of names)if(dirs.length>1)diagnostic("PACKAGE_AMBIGUOUS","Multiple indexed package manifests share name: "+name);
  function nearest(file:string):Manifest|undefined{
    let dir=posix.dirname(file);
    while(inside(dir)){const m=manifests.get(dir);if(m)return m;dir=posix.dirname(dir);}
  }
  function declared(file:string,name:string):boolean{
    const m=nearest(file);return !!m&&[m.dependencies,m.devDependencies,m.peerDependencies,m.optionalDependencies].some(d=>{
      const value=record(d)[name];return typeof value==="string"&&value.startsWith("workspace:");
    });
  }
  function packageRoot(name:string):string|undefined{
    const list=names.get(name);return list?.length===1?list[0]:undefined;
  }
  function modeFor(file:string,usage:"import"|"require"|undefined):ts.ResolutionMode {
    if(usage==="require")return ts.ModuleKind.CommonJS;
    if(usage==="import")return ts.ModuleKind.ESNext;
    if(file.endsWith(".mts")||file.endsWith(".mjs"))return ts.ModuleKind.ESNext;
    if(file.endsWith(".cts")||file.endsWith(".cjs"))return ts.ModuleKind.CommonJS;
    const options=perFile.get(file);
    if(options?.moduleResolution===ts.ModuleResolutionKind.Bundler||options?.module===ts.ModuleKind.ESNext)return ts.ModuleKind.ESNext;
    return nearest(file)?.type==="module"?ts.ModuleKind.ESNext:ts.ModuleKind.CommonJS;
  }
  // Node's legacy relative directory lookup is not always modeled by the
  // NodeNext checker (notably require("../")). Only use indexed manifests and
  // source files, never consult node_modules or the actual filesystem.
  function relativeDirectory(name:string,file:string):string|undefined{
    if(!/^(?:\.\.?)(?:\/|$)/.test(name)||name.includes("\\")||name.includes("\0"))return;
    const directory=posix.resolve(posix.dirname(file),name);
    if(!inside(directory)||!entries.has(directory))return;
    const manifestPath=posix.join(directory,"package.json");
    const manifest=manifests.get(directory);
    if(fs.has(manifestPath)&&!manifest)return;
    if(manifest?.type==="module")return;
    const main=manifest?.main;
    if(main!==undefined&&typeof main!=="string")return;
    if(typeof main==="string"&&main){
      if(posix.isAbsolute(main)||main.includes("\\")||main.includes("\0"))return;
      const entry=posix.resolve(directory,main);
      if(!inside(entry)||!(entry===directory||entry.startsWith(directory+"/")))return;
      const possibilities=[entry,entry+".js",posix.join(entry,"index.js")];
      return possibilities.find(p=>p.startsWith(directory+"/")&&/\.(?:js|cjs)$/.test(p)&&fs.has(p)&&nearest(p)?.type!=="module");
    }
    const index=posix.join(directory,"index.js");
    return fs.has(index)?index:undefined;
  }
  function resolve(name:string,file:string,usage?:"import"|"require"):ts.ResolvedModuleWithFailedLookupLocations&{atlasDirectoryFallback?:true} {
    const options=perFile.get(file)??safeOptions({});
    const mode=modeFor(file,usage);
    const direct=ts.resolveModuleName(name,file,options,virtualHost,undefined,undefined,mode);
    if(direct.resolvedModule)return direct;
    if(usage==="require"){
      const candidate=relativeDirectory(name,file);
      if(candidate)return {...direct,atlasDirectoryFallback:true,resolvedModule:{
        resolvedFileName:candidate,extension:candidate.endsWith(".cjs")?ts.Extension.Cjs:ts.Extension.Js,isExternalLibraryImport:false}};
    }
    const parts=name.split("/");
    const pkg=name.startsWith("@")?parts.slice(0,2).join("/"):parts[0]??"";
    if(!packageName(pkg)||!declared(file,pkg))return direct;
    const target=packageRoot(pkg);
    if(!target)return direct;
    // Model only the declared package in an otherwise virtual node_modules. No filesystem access.
    const prefix=ROOT+"/node_modules/"+pkg;
    const translate=(p:string)=>{p=norm(p);return p===prefix||p.startsWith(prefix+"/")?target+p.slice(prefix.length):p;};
    const dirs=new Set([ROOT+"/node_modules",...(pkg.startsWith("@")?[ROOT+"/node_modules/"+parts[0]]:[])]);
    const host:ts.ModuleResolutionHost={...virtualHost,fileExists:p=>fs.has(translate(p)),readFile:p=>fs.get(translate(p)),
      directoryExists:p=>dirs.has(norm(p))||entries.has(translate(p)),realpath:translate};
    const resolved=ts.resolveModuleName(name,file,options,host,undefined,undefined,mode);
    if(resolved.resolvedModule){
      return {...resolved,resolvedModule:{...resolved.resolvedModule,resolvedFileName:translate(resolved.resolvedModule.resolvedFileName)}};
    }
    return resolved;
  }
  function isInternal(name:string,file:string):boolean{
    const paths=perFile.get(file)?.paths??{};
    const pkg=name.startsWith("@")?name.split("/").slice(0,2).join("/"):name.split("/")[0]??"";
    return name.startsWith(".")||name.startsWith("/")||name.startsWith("#")||
      (declared(file,pkg)&&names.has(pkg))||Object.keys(paths).some(key=>{
        const i=key.indexOf("*");return i<0?key===name:name.startsWith(key.slice(0,i))&&name.endsWith(key.slice(i+1));
      });
  }
  return {resolve,isInternal,uncertain,commonJS:(file:string)=>modeFor(file,undefined)===ts.ModuleKind.CommonJS,options:safeOptions({})};
}
