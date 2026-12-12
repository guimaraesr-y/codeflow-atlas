import { readFileSync } from "node:fs";
import { analyzeTypeScript, reusableTypeScriptFiles, type AnalyzerInput } from "@codeflow/analyzer-ts";
type Request={protocolVersion:1;files:AnalyzerInput[];configs:[string,string][];reuseFiles?:string[]};
try {
  const raw=readFileSync(0);
  if(raw.length>128*1024*1024)throw new Error("Input limit");
  const request=JSON.parse(raw.toString("utf8")) as Request;
  if(request.protocolVersion!==1||!Array.isArray(request.files)||!Array.isArray(request.configs))throw new Error("Invalid protocol");
  const requested=request.reuseFiles??[];
  if(!Array.isArray(requested)||requested.length>50000||requested.some(id=>typeof id!=="string"))throw new Error("Invalid reuse protocol");
  const configs=new Map(request.configs);
  let plan:{eligible:boolean;reusedFiles:string[]}={eligible:false,reusedFiles:[]};
  if(request.reuseFiles!==undefined){
    try{plan=reusableTypeScriptFiles(request.files,configs,requested);}
    catch{/* A failed eligibility proof must not prevent ordinary analysis. */}
  }
  const {eligible,reusedFiles}=plan;
  const omitted=new Set(reusedFiles);
  const facts=analyzeTypeScript(request.files.filter(f=>!omitted.has(f.source.fileId)),configs);
  process.stdout.write(JSON.stringify({protocolVersion:1,facts,reusedFiles,closedWorld:eligible}));
} catch {
  process.stderr.write("Static analyzer worker failed\n");
  process.exitCode=1;
}
