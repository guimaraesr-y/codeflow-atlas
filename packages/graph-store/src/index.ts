import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {lstatSync,realpathSync,openSync,closeSync,constants} from "node:fs";
import {resolve,relative,isAbsolute,sep,join} from "node:path";
import {Graph} from "@codeflow/contracts";

const version=1, maxBytes=128*1024*1024, retention=3;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const within=(parent:string,child:string)=>{const r=relative(parent,child);return r===""||(!isAbsolute(r)&&r!==".."&&!r.startsWith(".."+sep));};
function realDirectory(path:string){
  const absolute=resolve(path), stat=lstatSync(absolute);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error("Expected existing real directory");
  return realpathSync(absolute);
}
function safeFile(path:string){
  try{
    const s=lstatSync(path);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||realpathSync(path)!==path)throw new Error("Unsafe cache file");
  }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
}
export function cacheLocation(workspace:string,directory:string){
  const root=realDirectory(workspace),dir=realDirectory(directory);
  if(within(root,dir))throw new Error("Cache must be outside analyzed workspace");
  const rootKey=hash(root),path=join(dir,"atlas-"+rootKey+".sqlite");
  for(const p of [path,path+"-journal",path+"-wal",path+"-shm"])safeFile(p);
  return {path,rootKey};
}
type Payload={body:string;digest:string};
function encode(value:unknown):Payload{
  const body=JSON.stringify(value);
  if(Buffer.byteLength(body)>maxBytes)throw new Error("Cache payload limit");
  return {body,digest:hash(body)};
}
function decode(row:unknown):unknown{
  if(!row)return undefined;
  const r=row as Payload;
  if(typeof r.body!=="string"||Buffer.byteLength(r.body)>maxBytes||hash(r.body)!==r.digest)throw new Error("Cache integrity check failed");
  return JSON.parse(r.body);
}
export type Partition="ts"|"python";
export class GraphStore{
  private readonly db:DatabaseSync;
  readonly rootKey:string;
  constructor(workspace:string,directory:string,options:{readOnly?:boolean}={}){
    const {path,rootKey}=cacheLocation(workspace,directory);this.rootKey=rootKey;
    // Exclusive pre-creation gives restrictive permissions on POSIX. Directory ACLs govern Windows.
    if(!options.readOnly){
      try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600));}
      catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;}
    }
    safeFile(path);
    const db=new DatabaseSync(path,{readOnly:options.readOnly??false});this.db=db;
    try{
      db.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;");
      const v=Number(db.prepare("PRAGMA user_version").get()?.user_version);
      if(v!==version&&(v!==0||options.readOnly))throw new Error("Unsupported cache schema");
      if(v===0){
        db.exec("BEGIN IMMEDIATE");
        try{
          const current=Number(db.prepare("PRAGMA user_version").get()?.user_version);
          if(current!==0&&current!==version)throw new Error("Unsupported cache schema");
          if(current===0&&db.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get())throw new Error("Refusing non-Atlas database");
          db.exec(`CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
            CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY,body TEXT NOT NULL,digest TEXT NOT NULL, published INTEGER NOT NULL) STRICT;
            CREATE TABLE IF NOT EXISTS partitions (language TEXT PRIMARY KEY,cache_key TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL) STRICT;
            PRAGMA user_version=1;`);
          db.prepare("INSERT OR IGNORE INTO metadata VALUES ('workspace',?)").run(rootKey);
          db.exec("COMMIT");
        }catch(e){db.exec("ROLLBACK");throw e;}
      }
      if(db.prepare("SELECT value FROM metadata WHERE key='workspace'").get()?.value!==rootKey)throw new Error("Cache workspace mismatch");
      const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
      if(JSON.stringify(objects)!==JSON.stringify([{type:"table",name:"metadata"},{type:"table",name:"partitions"},{type:"table",name:"snapshots"}]))
        throw new Error("Unexpected cache schema objects");
    }catch(e){db.close();throw e;}
  }
  readPartition(language:Partition,key:string):unknown{
    return decode(this.db.prepare("SELECT body,digest FROM partitions WHERE language=? AND cache_key=?").get(language,key));
  }
  publish(graph:Graph,parts:{language:Partition;key:string;facts:unknown}[]){
    const parsed=Graph.parse(graph);
    if(parsed.snapshot.status!=="complete")throw new Error("Only complete snapshots can be published");
    const snapshot=encode(parsed),encoded=parts.map(p=>({...p,...encode(p.facts)}));
    const db=this.db;
    let canonical=parsed;
    db.exec("BEGIN IMMEDIATE");
    try{
      const existing=db.prepare("SELECT body,digest FROM snapshots WHERE id=?").get(parsed.snapshot.id);
      if(existing){
        const old=Graph.parse(decode(existing));
        const normalize=(g:Graph)=>JSON.stringify({...g,snapshot:{...g.snapshot,createdAt:""}});
        if(normalize(old)!==normalize(parsed))throw new Error("Immutable snapshot collision");
        canonical=old;
      }else db.prepare("INSERT INTO snapshots VALUES (?,?,?,?)").run(parsed.snapshot.id,snapshot.body,snapshot.digest,Date.now());
      for(const language of ["ts","python"] as const)
        if(!encoded.some(p=>p.language===language))db.prepare("DELETE FROM partitions WHERE language=?").run(language);
      for(const p of encoded)db.prepare("INSERT INTO partitions VALUES (?,?,?,?) ON CONFLICT(language) DO UPDATE SET cache_key=excluded.cache_key,body=excluded.body,digest=excluded.digest WHERE partitions.cache_key<>excluded.cache_key OR partitions.digest<>excluded.digest").run(p.language,p.key,p.body,p.digest);
      db.prepare("INSERT INTO metadata VALUES ('latest',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(parsed.snapshot.id);
      db.prepare("DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY (id=?) DESC,published DESC,rowid DESC LIMIT ?)").run(parsed.snapshot.id,retention);
      db.exec("COMMIT");
      return canonical;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  latest(id?:string):Graph|undefined{
    const selected=id??this.db.prepare("SELECT value FROM metadata WHERE key='latest'").get()?.value;
    if(typeof selected!=="string")return undefined;
    const raw=decode(this.db.prepare("SELECT body,digest FROM snapshots WHERE id=?").get(selected));
    if(raw===undefined)return undefined;
    const graph=Graph.parse(raw);
    if(graph.snapshot.id!==selected||graph.snapshot.status!=="complete")throw new Error("Invalid persisted snapshot");
    return graph;
  }
  close(){this.db.close();}
}
