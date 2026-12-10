import {GraphStore} from "@codeflow/graph-store";
import type {PortableView,Graph,WorkspacePreferences,IndexPartition} from "@codeflow/contracts";
export function persistentViews(root:string,cache:string){
  function withStore<T>(fn:(store:GraphStore)=>T):T{
    const store=new GraphStore(root,cache);try{return fn(store);}finally{store.close();}
  }
  return {list:()=>withStore(s=>s.listViews()),save:(view:PortableView)=>withStore(s=>s.saveView(view)),delete:(id:string)=>withStore(s=>s.deleteView(id)),publish:(graph:Graph,parts?:IndexPartition[])=>withStore(s=>s.publish(graph,parts)),readPreferences:()=>withStore(s=>s.readPreferences()),savePreferences:(prefs:WorkspacePreferences)=>withStore(s=>s.savePreferences(prefs))};
}
