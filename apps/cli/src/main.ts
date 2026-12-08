#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { schemaVersion } from "@codeflow/contracts";

const help = "CodeFlow Atlas 0.1.0 (foundation)\nUsage: codeflow doctor [--json] | --help | --version\nIndexing and graph queries are not implemented yet.";
function pythonVersion(): string | null {
  // Search only absolute PATH entries, never the implicit working directory.
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  const names = process.platform === "win32" ? ["python.exe","python3.exe"] : ["python3","python"];
  for (const dir of dirs) {
    for (const name of names) {
      const cmd = join(dir,name);
      if (!existsSync(cmd) || cmd.toLowerCase().includes("windowsapps")) continue;
      const result = spawnSync(cmd,["-I","--version"],{cwd:tmpdir(),encoding:"utf8",timeout:3000,windowsHide:true,shell:false});
      if (result.status === 0) {
        const version = (result.stdout + result.stderr).trim();
        if (/^Python 3\.(11|12|13)\.\d+$/.test(version)) return version;
      }
    }
  }
  return null;
}
function run(args: string[]): number {
  if (args.length === 0 || (args.length === 1 && args[0] === "--help")) { console.log(help); return 0; }
  if (args.length === 1 && args[0] === "--version") { console.log("0.1.0"); return 0; }
  if (args[0] === "doctor" && (args.length === 1 || (args.length === 2 && args[1] === "--json"))) {
    const python = pythonVersion();
    const [major,minor] = process.versions.node.split(".").map(Number);
    const nodeSupported = major === 22 && (minor ?? 0) >= 13;
    const status = nodeSupported && python !== null ? "ok" : "partial";
    const result = {status,schemaVersion,node:process.versions.node,nodeSupported,python,platform:process.platform,stage:"foundation"};
    console.log(args[1] === "--json" ? JSON.stringify(result) : Object.entries(result).map(([k,v]) => k + ": " + String(v)).join("\n"));
    return status === "ok" ? 0 : 4;
  }
  console.error("Invalid or not-yet-implemented command. Use --help.");
  return 2;
}
process.exitCode = run(process.argv.slice(2));
