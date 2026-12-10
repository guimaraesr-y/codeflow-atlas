import {GraphStore} from "@codeflow/graph-store";
import type {PortableView,Graph,WorkspacePreferences,IndexPartition} from "@codeflow/contracts";
export function persistentViews(root:string,cache:string){
  function withStore<T>(fn:(store:GraphStore)=>T):T{
    const store=new GraphStore(root,cache);try{return fn(store);}finally{store.close();}
  }
  return {list:()=>withStore(s=>s.listViews()),save:(view:PortableView)=>withStore(s=>s.saveView(view)),delete:(id:string)=>withStore(s=>s.deleteView(id)),publish:(graph:Graph,parts?:IndexPartition[],fingerprint?:string)=>withStore(s=>{
    // An exact hit requires no partition IPC or writes. Recheck the marker
    // because another process could have published between preparation and acceptance.
    if(parts===undefined&&fingerprint!==undefined){
      const current=s.readIndex(fingerprint);
      if(!current||current.snapshot.id!==graph.snapshot.id)throw new Error("Prepared cache changed");
      return current;
    }
    return s.publish(graph,parts,fingerprint);
  }),readPreferences:()=>withStore(s=>s.readPreferences()),savePreferences:(prefs:WorkspacePreferences)=>withStore(s=>s.savePreferences(prefs))};
}
