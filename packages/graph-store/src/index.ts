import {DatabaseSync} from "node:sqlite";
import {hash as digest,randomUUID} from "node:crypto";
import {lstatSync,realpathSync,openSync,closeSync,constants} from "node:fs";
import {resolve,relative,isAbsolute,sep,join} from "node:path";
import {Graph,PortableView,type StoredView,WorkspacePreferences,defaultPreferences,IndexPartition} from "@codeflow/contracts";

const version=2, maxBytes=128*1024*1024, maxViewBytes=24*1024, retention=3;
const hash=(s:string)=>digest("sha256",s,"hex");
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
function checkedPayload(row:unknown,limit=maxBytes):Payload|undefined{
  if(!row)return undefined;
  const r=row as Payload;
  if(typeof r.body!=="string"||Buffer.byteLength(r.body)>limit||hash(r.body)!==r.digest)throw new Error("Cache integrity check failed");
  return r;
}
function decode(row:unknown,limit=maxBytes):unknown{
  const payload=checkedPayload(row,limit);
  return payload?JSON.parse(payload.body):undefined;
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
      if(![0,1,version].includes(v)||(v===0&&options.readOnly))throw new Error("Unsupported cache schema");
      if(v===0){
        db.exec("BEGIN IMMEDIATE");
        try{
          const current=Number(db.prepare("PRAGMA user_version").get()?.user_version);
          if(![0,1,version].includes(current))throw new Error("Unsupported cache schema");
          if(current===0&&db.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get())throw new Error("Refusing non-Atlas database");
          if(current===0)db.exec(`CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
            CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY,body TEXT NOT NULL,digest TEXT NOT NULL, published INTEGER NOT NULL) STRICT;
            CREATE TABLE IF NOT EXISTS partitions (language TEXT PRIMARY KEY,cache_key TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL) STRICT;
            PRAGMA user_version=1;`);
          if(current===0)db.prepare("INSERT INTO metadata VALUES ('workspace',?)").run(rootKey);
          db.exec("COMMIT");
        }catch(e){db.exec("ROLLBACK");throw e;}
      }
      if(db.prepare("SELECT value FROM metadata WHERE key='workspace'").get()?.value!==rootKey)throw new Error("Cache workspace mismatch");
      const verify=(schema:number)=>{
        const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
        const expected=["metadata","partitions",...(schema===2?["saved_views"]:[]),"snapshots"].map(name=>({type:"table",name}));
        if(JSON.stringify(objects)!==JSON.stringify(expected))throw new Error("Unexpected cache schema objects");
      };
      const current=Number(db.prepare("PRAGMA user_version").get()?.user_version);verify(current);
      if(current===1&&!options.readOnly){
        db.exec("BEGIN IMMEDIATE");
        try{
          const locked=Number(db.prepare("PRAGMA user_version").get()?.user_version);verify(locked);
          if(locked===1)db.exec("CREATE TABLE saved_views (id TEXT PRIMARY KEY,body TEXT NOT NULL,digest TEXT NOT NULL,created_at TEXT NOT NULL) STRICT; PRAGMA user_version=2;");
          else if(locked!==2)throw new Error("Unsupported cache schema");
          db.exec("COMMIT");
        }catch(e){db.exec("ROLLBACK");throw e;}
      }
    }catch(e){db.close();throw e;}
  }
  private partitionPayload(language:Partition,key:string){
    return checkedPayload(this.db.prepare("SELECT CASE WHEN length(CAST(body AS BLOB))<=? THEN body ELSE NULL END AS body,digest FROM partitions WHERE language=? AND cache_key=?").get(maxBytes,language,key));
  }
  readPartitionEntry(language:Partition,key:string){
    const payload=this.partitionPayload(language,key);
    return payload?{facts:JSON.parse(payload.body) as unknown,digest:payload.digest}:undefined;
  }
  readPreviousPartition(language:Partition):{key:string;facts:unknown}|undefined{
    const row=this.db.prepare("SELECT cache_key,CASE WHEN length(CAST(body AS BLOB))<=? THEN body ELSE NULL END AS body,digest FROM partitions WHERE language=?").get(maxBytes,language);
    const payload=checkedPayload(row);
    if(!payload)return undefined;
    if(typeof row?.cache_key!=="string"||!/^[0-9a-f]{64}$/.test(row.cache_key))throw new Error("Invalid partition key");
    return {key:row.cache_key,facts:JSON.parse(payload.body) as unknown};
  }
  readPartition(language:Partition,key:string):unknown{
    return this.readPartitionEntry(language,key)?.facts;
  }
  readIndex(fingerprint:string):Graph|undefined{
    // Atomically read marker + referenced payload in one statement; never
    // mix an index marker from one concurrent writer with another snapshot.
    const row=this.db.prepare("SELECT s.id,CASE WHEN length(CAST(s.body AS BLOB))<=? THEN s.body ELSE NULL END AS body,s.digest FROM metadata m JOIN metadata l ON l.key='latest' JOIN snapshots s ON s.id=l.value WHERE m.key='index:fingerprint:v1' AND m.value=?||':'||s.id").get(maxBytes,fingerprint);
    if(!row)return undefined;
    const graph=Graph.parse(decode(row));
    if(graph.snapshot.id!==row.id||graph.snapshot.status!=="complete")throw new Error("Invalid cached index");
    return graph;
  }
  publish(graph:Graph,parts?:IndexPartition[],fingerprint?:string){
    if(fingerprint!==undefined&&(!parts||!/^[0-9a-f]{64}$/.test(fingerprint)))throw new Error("Invalid index fingerprint");
    const parsed=Graph.parse(graph);
    if(parsed.snapshot.status!=="complete")throw new Error("Only complete snapshots can be published");
    const partitionInputs=parts?.map(p=>IndexPartition.parse(p));
    if(partitionInputs&&(partitionInputs.length>2||new Set(partitionInputs.map(p=>p.language)).size!==partitionInputs.length))throw new Error("Duplicate partitions");
    const snapshot=encode(parsed),encoded=partitionInputs?.map(p=>"retainedDigest" in p?p:{...p,...encode(p.facts)});
    const db=this.db;
    let canonical=parsed;
    db.exec("BEGIN IMMEDIATE");
    try{
      // Verify retained rows before changing any state. A concurrent writer may
      // have replaced the partition between preparation and publication.
      for(const p of encoded??[])if("retainedDigest" in p){
        const payload=this.partitionPayload(p.language,p.key);
        if(!payload||payload.digest!==p.retainedDigest)throw new Error("Prepared partition changed");
      }
      const existing=db.prepare("SELECT CASE WHEN length(CAST(body AS BLOB))<=? THEN body ELSE NULL END AS body,digest FROM snapshots WHERE id=?").get(maxBytes,parsed.snapshot.id);
      if(existing){
        const payload=checkedPayload(existing)!;
        // Byte-identical, digest-checked content is already the canonical
        // graph parsed above. No need to decode/validate the same bytes twice.
        if(payload.body!==snapshot.body){
          const old=Graph.parse(JSON.parse(payload.body));
          const normalize=(g:Graph)=>JSON.stringify({...g,snapshot:{...g.snapshot,createdAt:""}});
          if(normalize(old)!==normalize(parsed))throw new Error("Immutable snapshot collision");
          canonical=old;
        }
      }else db.prepare("INSERT INTO snapshots VALUES (?,?,?,?)").run(parsed.snapshot.id,snapshot.body,snapshot.digest,Date.now());
      if(encoded){
      for(const language of ["ts","python"] as const)
        if(!encoded.some(p=>p.language===language))db.prepare("DELETE FROM partitions WHERE language=?").run(language);
      for(const p of encoded)if(!("retainedDigest" in p))db.prepare("INSERT INTO partitions VALUES (?,?,?,?) ON CONFLICT(language) DO UPDATE SET cache_key=excluded.cache_key,body=excluded.body,digest=excluded.digest WHERE partitions.cache_key<>excluded.cache_key OR partitions.digest<>excluded.digest").run(p.language,p.key,p.body,p.digest);
      }
      db.prepare("INSERT INTO metadata VALUES ('latest',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(parsed.snapshot.id);
      if(fingerprint!==undefined)db.prepare("INSERT INTO metadata VALUES ('index:fingerprint:v1',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(fingerprint+":"+parsed.snapshot.id);
      else db.prepare("DELETE FROM metadata WHERE key='index:fingerprint:v1'").run();
      db.prepare("DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY (id=?) DESC,published DESC,rowid DESC LIMIT ?)").run(parsed.snapshot.id,retention);
      db.exec("COMMIT");
      return canonical;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  latest(id?:string):Graph|undefined{
    const selected=id??this.db.prepare("SELECT value FROM metadata WHERE key='latest'").get()?.value;
    if(typeof selected!=="string")return undefined;
    const raw=decode(this.db.prepare("SELECT CASE WHEN length(CAST(body AS BLOB))<=? THEN body ELSE NULL END AS body,digest FROM snapshots WHERE id=?").get(maxBytes,selected));
    if(raw===undefined)return undefined;
    const graph=Graph.parse(raw);
    if(graph.snapshot.id!==selected||graph.snapshot.status!=="complete")throw new Error("Invalid persisted snapshot");
    return graph;
  }
  readPreferences():WorkspacePreferences{
    const row=this.db.prepare("SELECT CASE WHEN length(CAST(value AS BLOB))<=1024 THEN value ELSE NULL END AS value FROM metadata WHERE key='preferences:v1'").get();
    if(!row)return {...defaultPreferences};
    if(typeof row.value!=="string"||Buffer.byteLength(row.value)>1024)throw new Error("Invalid workspace preferences");
    return WorkspacePreferences.parse(JSON.parse(row.value));
  }
  savePreferences(input:WorkspacePreferences):WorkspacePreferences{
    const prefs=WorkspacePreferences.parse(input);
    this.db.prepare("INSERT INTO metadata VALUES ('preferences:v1',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(prefs));
    return prefs;
  }
  listViews():StoredView[]{
    if(Number(this.db.prepare("PRAGMA user_version").get()?.user_version)!==2)return [];
    return this.db.prepare("SELECT id,CASE WHEN length(CAST(body AS BLOB))<=? THEN body ELSE NULL END AS body,digest,created_at FROM saved_views ORDER BY created_at DESC,id LIMIT 100").all(maxViewBytes).map(row=>{
      const view=PortableView.parse(decode(row,maxViewBytes));
      if(typeof row.id!=="string"||typeof row.created_at!=="string")throw new Error("Invalid saved view");
      return {id:row.id,createdAt:row.created_at,view};
    });
  }
  saveView(input:PortableView):StoredView{
    const view=PortableView.parse(input),encoded=encode(view);
    if(Buffer.byteLength(encoded.body)>maxViewBytes)throw new Error("Saved view payload limit");
    const result={id:randomUUID(),createdAt:new Date().toISOString(),view},db=this.db;
    db.exec("BEGIN IMMEDIATE");
    try{
      if(Number(db.prepare("SELECT count(*) AS n FROM saved_views").get()?.n)>=100)throw new Error("Saved view limit (100)");
      db.prepare("INSERT INTO saved_views VALUES (?,?,?,?)").run(result.id,encoded.body,encoded.digest,result.createdAt);
      db.exec("COMMIT");return result;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  deleteView(id:string):boolean{return Number(this.db.prepare("DELETE FROM saved_views WHERE id=?").run(id).changes)>0;}
  close(){this.db.close();}
}
