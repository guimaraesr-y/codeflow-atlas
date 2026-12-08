import { readFileSync } from "node:fs";
import { analyzeTypeScript, type AnalyzerInput } from "@codeflow/analyzer-ts";
type Request={protocolVersion:1;files:AnalyzerInput[];configs:[string,string][]};
try {
  const raw=readFileSync(0);
  if(raw.length>128*1024*1024)throw new Error("Input limit");
  const request=JSON.parse(raw.toString("utf8")) as Request;
  if(request.protocolVersion!==1||!Array.isArray(request.files)||!Array.isArray(request.configs))throw new Error("Invalid protocol");
  const facts=analyzeTypeScript(request.files,new Map(request.configs));
  process.stdout.write(JSON.stringify({protocolVersion:1,facts}));
} catch {
  process.stderr.write("Static analyzer worker failed\n");
  process.exitCode=1;
}
