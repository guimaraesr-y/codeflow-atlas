#!/usr/bin/env node
import { schemaVersion } from "@codeflow/contracts";

const help = "CodeFlow Atlas 0.1.0 (static index preview)\nUsage: codeflow doctor [--json] | index <path> [--json] [--cache <directory>] [--full] | open <path> [--cache <directory>] | --help | --version\nJS/TS/Python indexing is experimental; local control-flow is experimental; search, flow, path, cfg, files, entries and diagnostics available with --workspace <path>; optional SQLite cache outside workspace: --cache <directory> (existing directory).";
async function run(args: string[]): Promise<number> {
  if (args.length === 0 || (args.length === 1 && args[0] === "--help")) { console.log(help); return 0; }
  if (args.length === 1 && args[0] === "--version") { console.log("0.1.0"); return 0; }
  if (args[0] === "doctor" && (args.length === 1 || (args.length === 2 && args[1] === "--json"))) {
    const {findPython}=await import('@codeflow/core');
    const python = findPython()?.version??null;
    const [major,minor] = process.versions.node.split(".").map(Number);
    const nodeSupported = major === 22 && (minor ?? 0) >= 13;
    const status = nodeSupported && python !== null ? "ok" : "partial";
    const result = {status,schemaVersion,node:process.versions.node,nodeSupported,python,platform:process.platform,stage:"static-index-preview"};
    console.log(args[1] === "--json" ? JSON.stringify(result) : Object.entries(result).map(([k,v]) => k + ": " + String(v)).join("\n"));
    return status === "ok" ? 0 : 4;
  }
  if(args[0]==="desktop-host"){
    const workspace=args[1];
    if(!workspace||workspace.startsWith("--")||(args.length!==2&&(args.length!==4||args[2]!=="--cache"||!args[3]||args[3].startsWith("--"))))return 2;
    const {launchDesktop}=await import("./launcher.js");
    return launchDesktop(workspace,args[3]);
  }
  if(args[0]==="open"){
    const workspace=args[1];
    if(!workspace||workspace.startsWith("--")||(args.length!==2&&(args.length!==4||args[2]!=="--cache"||!args[3]||args[3].startsWith("--")))){console.error("Usage: codeflow open <path> [--cache <directory>]");return 2;}
    try{
      const {realpathSync,lstatSync}=await import("node:fs"),{basename}=await import("node:path");
      if(lstatSync(workspace).isSymbolicLink())throw new Error("Unsafe root");
      const root=realpathSync(workspace);
      const {loadGraph}=await import("./snapshot.js"),{readIndexedSource}=await import("@codeflow/core"),{startServer}=await import("@codeflow/server");
      const graph=await loadGraph(root,args[3]?{cache:args[3]}:{});
      const {reindexWorkspace,prepareReindexWorkspace}=await import("./reindex.js");
        const {persistentViews}=await import("./view-store.js");
        const persistence=args[3]?persistentViews(root,args[3]):undefined;
        const server=await startServer(graph,{workspaceName:basename(root),readSource:source=>readIndexedSource(root,source),reindex:(progress,signal)=>args[3]?prepareReindexWorkspace(root,args[3],progress,signal):reindexWorkspace(root,progress,signal),
          ...(persistence?{views:persistence,publishReindex:persistence.publish,preferences:{read:persistence.readPreferences,save:persistence.savePreferences}}:{})});
      console.log("Local session URL (single-use; keep private): "+server.launchUrl);
      console.log("Press Ctrl+C to close.");
      const close=()=>{void server.close().catch(()=>{process.exitCode=3;});};
      process.once("SIGINT",close);process.once("SIGTERM",close);
      return 0;
    }catch{console.error("Local server failed to start.");return 3;}
  }
  if(args[0]==="index"){
    const workspace=args[1];let cache:string|undefined,full=false,json=false;
    if(!workspace||workspace.startsWith("--")){console.error("Expected workspace");return 2;}
    for(let i=2;i<args.length;i++){
      if(args[i]==="--json"&&!json)json=true;
      else if(args[i]==="--full"&&!full)full=true;
      else if(args[i]==="--cache"&&cache===undefined&&args[i+1]&&!args[i+1]!.startsWith("--"))cache=args[++i];
      else{console.error("Invalid or duplicate index option");return 2;}
    }
    try {
      const {loadGraph}=await import("./snapshot.js");
      const g=await loadGraph(workspace,{...(cache?{cache}:{}),full});
      if(json) console.log(JSON.stringify(g));
      else console.log(JSON.stringify({snapshotId:g.snapshot.id,status:g.snapshot.status,coverage:g.snapshot.coverage,symbols:g.symbols.length,controls:g.controls.length,edges:g.edges.length,diagnostics:g.diagnostics},null,2));
      return g.snapshot.status==="complete"?0:4;
    }catch {
      console.error("Index failed: workspace, cache or analyzer failed. No project code was intentionally executed.");
      return 3;
    }
  }
  if(["search","flow","path","cfg","files","entries","diagnostics"].includes(args[0]??"")){
    const {runQueryCommand}=await import("./queries.js");
    return runQueryCommand(args);
  }
  console.error("Invalid or not-yet-implemented command. Use --help.");
  return 2;
}
process.exitCode = await run(process.argv.slice(2));
