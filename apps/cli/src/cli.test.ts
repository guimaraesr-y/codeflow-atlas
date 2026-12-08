import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const main=fileURLToPath(new URL("./main.js",import.meta.url));
function cli(...args:string[]) { return spawnSync(process.execPath,[main,...args],{encoding:"utf8",timeout:10000}); }
test("help explicitly distinguishes foundation",()=>{
  const r=cli("--help"); assert.equal(r.status,0); assert.match(r.stdout,/not implemented yet/);
});
test("version and invalid argument",()=>{
  assert.equal(cli("--version").stdout.trim(),"0.1.0");
  assert.equal(cli("index",".").status,2);
  assert.equal(cli("doctor","--unknown").status,2);
});
test("doctor JSON is machine readable",()=>{
  const r=cli("doctor","--json"); assert.ok(r.status===0 || r.status===4);
  const result=JSON.parse(r.stdout); assert.equal(result.schemaVersion,1); assert.equal(result.stage,"foundation");
  assert.equal(result.status,r.status===0?"ok":"partial");
});
